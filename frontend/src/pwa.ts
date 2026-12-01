import { useEffect, useState } from "react";

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
  prompt(): Promise<void>;
}

export type InstallPlatform =
  | "ios-safari"
  | "ios-other"
  | "ios-inapp"
  | "android-inapp"
  | "android"
  | "desktop-safari"
  | "desktop";

export interface PwaInstallState {
  installed: boolean;
  canPromptNative: boolean;
  platform: InstallPlatform;
  isMobile: boolean;
}

const DISMISS_STORAGE_KEY = "mukisaims_install_banner_dismissed";

let deferredPrompt: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function isStandaloneMode(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: minimal-ui)").matches ||
    window.matchMedia("(display-mode: window-controls-overlay)").matches ||
    nav.standalone === true ||
    document.referrer.startsWith("android-app://")
  );
}

export function detectInstallPlatform(): { platform: InstallPlatform; isMobile: boolean } {
  if (typeof navigator === "undefined") {
    return { platform: "desktop", isMobile: false };
  }

  const ua = navigator.userAgent || "";
  const isIOS =
    /iPhone|iPad|iPod/i.test(ua) ||
    // iPadOS 13+ reports Macintosh in the UA string with multi-touch support.
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const isInApp =
    /FBAN|FBAV|Instagram|WhatsApp|Line\/|MicroMessenger|Twitter|LinkedInApp|Snapchat|TikTok|wv\)/i.test(
      ua
    );

  if (isIOS) {
    if (isInApp) return { platform: "ios-inapp", isMobile: true };
    const isThirdPartyIOS = /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i.test(ua);
    const isSafari = /Safari/i.test(ua) && !isThirdPartyIOS;
    return { platform: isSafari ? "ios-safari" : "ios-other", isMobile: true };
  }

  if (isAndroid) {
    return { platform: isInApp ? "android-inapp" : "android", isMobile: true };
  }

  const isDesktopSafari = /Safari/i.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox/i.test(ua);
  const isMobileGeneric = /Mobile|Tablet|HarmonyOS|KaiOS|Opera Mini|IEMobile/i.test(ua);
  if (isMobileGeneric) {
    return { platform: "android", isMobile: true };
  }
  return { platform: isDesktopSafari ? "desktop-safari" : "desktop", isMobile: false };
}

// Attach global listeners at module load so an early `beforeinstallprompt` is never missed.
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notifyListeners();
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    notifyListeners();
  });
}

export async function promptNativeInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  if (!deferredPrompt) return "unavailable";
  const promptEvent = deferredPrompt;
  deferredPrompt = null;
  notifyListeners();
  try {
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    return choice.outcome;
  } catch {
    return "unavailable";
  }
}

export function isInstallBannerDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISS_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function dismissInstallBanner(): void {
  try {
    window.localStorage.setItem(DISMISS_STORAGE_KEY, "1");
  } catch {
    // Ignore restricted storage environments.
  }
}

export function usePwaInstall(): PwaInstallState {
  const [state, setState] = useState<PwaInstallState>(() => {
    const { platform, isMobile } = detectInstallPlatform();
    return {
      installed: isStandaloneMode(),
      canPromptNative: deferredPrompt !== null,
      platform,
      isMobile,
    };
  });

  useEffect(() => {
    const update = () => {
      const { platform, isMobile } = detectInstallPlatform();
      setState({
        installed: isStandaloneMode(),
        canPromptNative: deferredPrompt !== null,
        platform,
        isMobile,
      });
    };

    listeners.add(update);
    const mq = window.matchMedia("(display-mode: standalone)");
    mq.addEventListener?.("change", update);
    update();

    return () => {
      listeners.delete(update);
      mq.removeEventListener?.("change", update);
    };
  }, []);

  return state;
}
