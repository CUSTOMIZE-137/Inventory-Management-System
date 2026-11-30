import { useEffect, useState } from "react";
import {
  Download,
  ExternalLink,
  MoreVertical,
  PlusSquare,
  Share,
  Smartphone,
} from "lucide-react";
import type { InstallPlatform } from "../pwa";
import { Button, Modal } from "./ui/primitives";

interface InstallPwaModalProps {
  open: boolean;
  onClose: () => void;
  platform: InstallPlatform;
  canPromptNative: boolean;
  onPromptNative: () => Promise<void>;
}

type GuideTab = "ios" | "android" | "desktop";

function defaultTabForPlatform(platform: InstallPlatform): GuideTab {
  if (platform === "ios-safari" || platform === "ios-other" || platform === "ios-inapp") {
    return "ios";
  }
  if (platform === "android" || platform === "android-inapp") {
    return "android";
  }
  return "desktop";
}

export function InstallPwaModal({
  open,
  onClose,
  platform,
  canPromptNative,
  onPromptNative,
}: InstallPwaModalProps) {
  const [tab, setTab] = useState<GuideTab>(() => defaultTabForPlatform(platform));
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    if (open) {
      setTab(defaultTabForPlatform(platform));
    }
  }, [open, platform]);

  const handleNativeInstall = async () => {
    setInstalling(true);
    try {
      await onPromptNative();
      onClose();
    } finally {
      setInstalling(false);
    }
  };

  const isInApp = platform === "ios-inapp" || platform === "android-inapp";

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Install MukisaIMS App"
      description="Add MukisaIMS to your home screen for full-screen access, faster startup, and offline stock tracking."
    >
      <div className="space-y-4">
        {canPromptNative && (
          <div className="space-y-3 rounded-xl border border-amber-400/40 bg-amber-400/10 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-amber-200">
              <Smartphone className="h-4 w-4 shrink-0" aria-hidden="true" />
              Ready for one-tap installation on this device
            </div>
            <Button
              type="button"
              className="w-full"
              disabled={installing}
              aria-busy={installing}
              onClick={() => void handleNativeInstall()}
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              {installing ? "Opening installer..." : "Install MukisaIMS Now"}
            </Button>
          </div>
        )}

        {isInApp && (
          <div className="space-y-1 rounded-xl border border-sky-500/40 bg-sky-500/10 p-3.5 text-xs text-sky-100">
            <p className="flex items-center gap-1.5 font-semibold text-sky-200">
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Opened inside an in-app browser
            </p>
            <p>
              Tap the menu button in the corner and choose{" "}
              <strong>
                {platform === "ios-inapp" ? "Open in Safari" : "Open in Chrome / System Browser"}
              </strong>{" "}
              first, then follow the steps below.
            </p>
          </div>
        )}

        {/* OS Switcher with semantic ARIA tablist and non-CTA segmented styling */}
        <div
          role="tablist"
          aria-label="Choose device platform"
          className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 p-1"
        >
          {(
            [
              { id: "ios", label: "iPhone / iPad" },
              { id: "android", label: "Android" },
              { id: "desktop", label: "Desktop" },
            ] as const
          ).map((option) => (
            <button
              key={option.id}
              type="button"
              role="tab"
              aria-selected={tab === option.id}
              onClick={() => setTab(option.id)}
              className={`min-h-10 flex-1 rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer ${
                tab === option.id
                  ? "bg-zinc-800 text-zinc-50 shadow-xs"
                  : "text-zinc-400 hover:text-zinc-100"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>

        {tab === "ios" && (
          <ol className="relative space-y-4 pl-1 text-sm text-zinc-200">
            <li className="relative flex items-start gap-3 pb-1">
              <span
                aria-hidden="true"
                className="absolute left-3 top-7 bottom-0 w-px bg-zinc-700"
              />
              <span className="relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-amber-400/50 bg-zinc-900 text-xs font-bold text-amber-300">
                1
              </span>
              <div className="min-w-0 pt-0.5">
                <p className="flex items-center gap-1.5 font-medium text-zinc-100">
                  Tap the Share icon <Share className="inline h-4 w-4 text-sky-400" aria-hidden="true" />
                </p>
                <p className="mt-0.5 text-xs text-zinc-400">
                  {platform === "ios-other"
                    ? "Find the Share icon in your browser's address bar. On older iOS versions, open this URL in Safari."
                    : "In Safari, tap the Share button at the bottom of your screen (or top-right on iPad)."}
                </p>
              </div>
            </li>
            <li className="relative flex items-start gap-3 pb-1">
              <span
                aria-hidden="true"
                className="absolute left-3 top-7 bottom-0 w-px bg-zinc-700"
              />
              <span className="relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-amber-400/50 bg-zinc-900 text-xs font-bold text-amber-300">
                2
              </span>
              <div className="min-w-0 pt-0.5">
                <p className="flex items-center gap-1.5 font-medium text-zinc-100">
                  Select Add to Home Screen{" "}
                  <PlusSquare className="inline h-4 w-4 text-amber-300" aria-hidden="true" />
                </p>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Scroll down the share sheet and tap <strong>Add to Home Screen</strong>.
                </p>
              </div>
            </li>
            <li className="relative flex items-start gap-3">
              <span className="relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-amber-400/50 bg-zinc-900 text-xs font-bold text-amber-300">
                3
              </span>
              <div className="min-w-0 pt-0.5">
                <p className="font-medium text-zinc-100">Tap Add</p>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Confirm the name <strong>MukisaIMS</strong> and tap <strong>Add</strong> in the
                  top-right corner. Launch it from your Home Screen like a native app.
                </p>
              </div>
            </li>
          </ol>
        )}

        {tab === "android" && (
          <ol className="relative space-y-4 pl-1 text-sm text-zinc-200">
            <li className="relative flex items-start gap-3 pb-1">
              <span
                aria-hidden="true"
                className="absolute left-3 top-7 bottom-0 w-px bg-zinc-700"
              />
              <span className="relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-amber-400/50 bg-zinc-900 text-xs font-bold text-amber-300">
                1
              </span>
              <div className="min-w-0 pt-0.5">
                <p className="flex items-center gap-1.5 font-medium text-zinc-100">
                  Open the browser menu{" "}
                  <MoreVertical className="inline h-4 w-4 text-amber-300" aria-hidden="true" />
                </p>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Tap the three-dot (⋮) or menu (☰) icon in Chrome, Edge, Samsung Internet, or
                  Firefox.
                </p>
              </div>
            </li>
            <li className="relative flex items-start gap-3 pb-1">
              <span
                aria-hidden="true"
                className="absolute left-3 top-7 bottom-0 w-px bg-zinc-700"
              />
              <span className="relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-amber-400/50 bg-zinc-900 text-xs font-bold text-amber-300">
                2
              </span>
              <div className="min-w-0 pt-0.5">
                <p className="font-medium text-zinc-100">Tap Install app or Add to Home screen</p>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Choose <strong>Install app</strong> (Chrome / Edge / Firefox) or{" "}
                  <strong>Add page to → Home screen</strong> (Samsung Internet).
                </p>
              </div>
            </li>
            <li className="relative flex items-start gap-3">
              <span className="relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-amber-400/50 bg-zinc-900 text-xs font-bold text-amber-300">
                3
              </span>
              <div className="min-w-0 pt-0.5">
                <p className="font-medium text-zinc-100">Confirm Install</p>
                <p className="mt-0.5 text-xs text-zinc-400">
                  <strong>MukisaIMS</strong> will appear in your app drawer and home screen with
                  offline support.
                </p>
              </div>
            </li>
          </ol>
        )}

        {tab === "desktop" && (
          <div className="divide-y divide-zinc-800 rounded-xl border border-zinc-800 bg-zinc-950/60 text-xs text-zinc-300">
            <div className="space-y-1 p-3.5">
              <p className="font-semibold text-zinc-100">
                Chrome / Edge / Brave (Windows, macOS, Linux)
              </p>
              <p className="text-zinc-400">
                Click the <strong>Install</strong> icon on the right side of the address bar, or
                open the browser menu and select <strong>Install MukisaIMS</strong>.
              </p>
            </div>
            <div className="space-y-1 p-3.5">
              <p className="font-semibold text-zinc-100">Safari (macOS Sonoma+)</p>
              <p className="text-zinc-400">
                Click <strong>File → Add to Dock…</strong> (or click the Share icon in the toolbar
                and choose <strong>Add to Dock</strong>).
              </p>
            </div>
          </div>
        )}

        <div className="flex justify-end pt-1">
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Modal>
  );
}
