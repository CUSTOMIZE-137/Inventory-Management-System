import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Loader2,
  LogOut,
  Package,
  RefreshCw,
  Shield,
  Smartphone,
  WifiOff,
  X,
} from "lucide-react";
import {
  fetchCurrentUser,
  formatNetworkError,
  getCachedUser,
  getStoredToken,
  loginRequest,
  setStoredToken,
} from "./auth";
import type { UserRead, UserRole } from "./api/types";
import { db, requestPersistentStorage, type QueuedTransaction } from "./db";
import {
  dismissInstallBanner,
  isInstallBannerDismissed,
  promptNativeInstall,
  usePwaInstall,
} from "./pwa";
import {
  clearRejectedTransactions,
  discardQueuedTransaction,
  restoreQueuedTransaction,
  syncTransactionQueue,
} from "./sync";
import { formatRole } from "./lib/utils";
import { InstallPwaModal } from "./components/InstallPwaModal";
import { AdminDashboard } from "./views/AdminDashboard";
import { RequestorDashboard } from "./views/RequestorDashboard";
import { StoreManagerDashboard } from "./views/StoreManagerDashboard";
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Label,
} from "./components/ui/primitives";
import "./style.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
    },
  },
});

function roleBadgeVariant(role: UserRole): "admin" | "manager" | "requestor" {
  if (role === "ADMIN") return "admin";
  if (role === "STORE_MANAGER") return "manager";
  return "requestor";
}

export interface NavigationSignal {
  target: "home" | "queue";
  nonce: number;
}

/**
 * Root application shell managing authentication state, online/offline connectivity
 * listeners, automatic IndexedDB outbox syncing on reconnect, and role-based routing
 * to the ADMIN, STORE_MANAGER, or REQUESTOR workspace.
 */
function AppShell() {
  const client = useQueryClient();
  const [token, setToken] = useState<string | null>(() => getStoredToken());
  const [user, setUser] = useState<UserRead | null>(() => getCachedUser());
  const [loadingProfile, setLoadingProfile] = useState<boolean>(Boolean(getStoredToken()));

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [online, setOnline] = useState<boolean>(() => navigator.onLine);
  const [queue, setQueue] = useState<QueuedTransaction[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [navSignal, setNavSignal] = useState<NavigationSignal>({ target: "home", nonce: 0 });

  const pwa = usePwaInstall();
  const [installModalOpen, setInstallModalOpen] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState<boolean>(() => isInstallBannerDismissed());

  const handleInstallClick = useCallback(async () => {
    if (pwa.canPromptNative) {
      const outcome = await promptNativeInstall();
      if (outcome !== "unavailable") return;
    }
    setInstallModalOpen(true);
  }, [pwa.canPromptNative]);

  const handleDismissBanner = useCallback(() => {
    dismissInstallBanner();
    setBannerDismissed(true);
  }, []);

  const refreshQueue = useCallback(async () => {
    const items = await db.transactionQueue.orderBy("created_at").toArray();
    setQueue(items);
  }, []);

  const handleSignOut = useCallback(() => {
    setStoredToken(null);
    setToken(null);
    setUser(null);
    setAuthError(null);
    client.clear();
  }, [client]);

  const runSync = useCallback(async () => {
    if (!getStoredToken()) return;
    setSyncing(true);
    try {
      const result = await syncTransactionQueue();
      await refreshQueue();
      if (result.authExpired) {
        handleSignOut();
        setAuthError(result.lastError);
        return;
      }
      if (result.created > 0 || result.replayed > 0) {
        await Promise.all([
          client.invalidateQueries({ queryKey: ["items"] }),
          client.invalidateQueries({ queryKey: ["transactions"] }),
          client.invalidateQueries({ queryKey: ["admin-summary"] }),
        ]);
      }
    } finally {
      setSyncing(false);
    }
  }, [client, handleSignOut, refreshQueue]);

  useEffect(() => {
    void requestPersistentStorage();
    void refreshQueue();
  }, [refreshQueue]);

  useEffect(() => {
    const onOnline = () => {
      setOnline(true);
      void runSync();
    };
    const onOffline = () => setOnline(false);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        const isNowOnline = navigator.onLine;
        setOnline(isNowOnline);
        if (isNowOnline) {
          void runSync();
        }
      }
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [runSync]);

  useEffect(() => {
    if (!token) {
      setUser(null);
      setLoadingProfile(false);
      return;
    }
    let cancelled = false;
    setLoadingProfile(true);
    void fetchCurrentUser()
      .then((profile) => {
        if (!cancelled) {
          setUser(profile);
          if (navigator.onLine) {
            void runSync();
          }
        }
      })
      .catch((err) => {
        if (!cancelled) {
          handleSignOut();
          setAuthError(formatNetworkError(err, "Please sign in to continue."));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingProfile(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, handleSignOut, runSync]);

  const handleLogin = async (event: FormEvent) => {
    event.preventDefault();
    setAuthError(null);
    setSigningIn(true);
    try {
      const response = await loginRequest(email.trim(), password);
      setToken(response.access_token);
      setUser(response.user);
      setPassword("");
      setShowPassword(false);
      await client.invalidateQueries();
      await refreshQueue();
      if (navigator.onLine) {
        await runSync();
      }
    } catch (err) {
      setAuthError(formatNetworkError(err, "Unable to sign in. Verify your credentials."));
    } finally {
      setSigningIn(false);
    }
  };

  const handleDiscardQueued = async (key: string) => {
    await discardQueuedTransaction(key);
    await refreshQueue();
    await client.invalidateQueries({ queryKey: ["items"] });
  };

  const handleRestoreQueued = async (entry: QueuedTransaction) => {
    await restoreQueuedTransaction(entry);
    await refreshQueue();
    await client.invalidateQueries({ queryKey: ["items"] });
  };

  const handleClearRejected = async () => {
    await clearRejectedTransactions();
    await refreshQueue();
    await client.invalidateQueries({ queryKey: ["items"] });
  };

  const handleBrandClick = () => {
    setNavSignal((prev) => ({ target: "home", nonce: prev.nonce + 1 }));
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleOpenQueue = () => {
    setNavSignal((prev) => ({ target: "queue", nonce: prev.nonce + 1 }));
  };

  const pendingCount = queue.length;
  const rejectedCount = queue.filter((q) => Boolean(q.error)).length;

  const renderSyncPill = () => {
    if (!online) {
      return (
        <Badge variant="warning" className="gap-1.5 py-1">
          <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Offline{pendingCount > 0 ? ` · ${pendingCount} queued` : ""}</span>
        </Badge>
      );
    }
    if (rejectedCount > 0 && !syncing) {
      return (
        <Button
          type="button"
          size="sm"
          variant="destructive-outline"
          onClick={handleOpenQueue}
          title="Review failed offline transactions"
        >
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
          <span>
            {rejectedCount} Failed · Review
          </span>
        </Button>
      );
    }
    if (syncing) {
      return (
        <Badge variant="info" className="gap-1.5 py-1" role="status">
          <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          <span>
            Syncing {pendingCount} {pendingCount === 1 ? "entry" : "entries"}...
          </span>
        </Badge>
      );
    }
    if (pendingCount > 0) {
      return (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void runSync()}
          title="Sync pending offline entries now"
        >
          <RefreshCw className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
          <span>
            {pendingCount} Pending · Sync Now
          </span>
        </Button>
      );
    }
    return (
      <Badge variant="success" className="gap-1.5 py-1">
        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
        <span className="hidden xs:inline">Online · </span>Synced
      </Badge>
    );
  };

  return (
    <div className="min-h-dvh bg-zinc-950 text-zinc-100 flex flex-col">
      {/* Persistent Top Status Bar */}
      <header className="sticky top-0 z-30 border-b border-zinc-800 bg-zinc-950/90 backdrop-blur-md safe-top">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-4 py-2.5 sm:px-6">
          <button
            type="button"
            onClick={handleBrandClick}
            className="flex min-h-11 items-center gap-2.5 rounded-lg pr-2 text-left transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer"
            aria-label="MukisaIMS Home"
          >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-400 text-zinc-950 shadow-sm">
              <Package className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <span className="block truncate text-sm font-bold leading-tight text-zinc-50">
                MukisaIMS
              </span>
              <span className="hidden text-[11px] text-zinc-400 sm:block">
                Real-Time Inventory Ledger
              </span>
            </div>
          </button>

          <div className="flex items-center gap-2">
            {renderSyncPill()}

            {!pwa.installed && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleInstallClick()}
                aria-label="Install MukisaIMS app"
                className="hidden sm:inline-flex"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Install</span>
              </Button>
            )}

            {user && (
              <>
                <div className="hidden items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900 px-3 py-1.5 md:flex">
                  <span className="text-xs font-medium text-zinc-200">{user.full_name}</span>
                  <Badge variant={roleBadgeVariant(user.role)}>
                    <Shield className="h-3 w-3" aria-hidden="true" />
                    {formatRole(user.role)}
                  </Badge>
                </div>
                <Badge variant={roleBadgeVariant(user.role)} className="hidden sm:inline-flex md:hidden">
                  {formatRole(user.role)}
                </Badge>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={handleSignOut}
                  aria-label="Sign out"
                >
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden sm:inline">Sign Out</span>
                </Button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Mobile Cross-OS Install Prompt Banner (hidden once installed or dismissed) */}
      {pwa.isMobile && !pwa.installed && !bannerDismissed && (
        <div className="border-b border-amber-400/20 bg-amber-400/10">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-2 sm:px-6">
            <div className="flex min-w-0 items-center gap-2.5">
              <Smartphone className="h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
              <p className="truncate text-xs text-amber-100">
                Install <strong className="font-semibold text-amber-200">MukisaIMS</strong> for
                full-screen &amp; offline access
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => void handleInstallClick()}
              >
                Install
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label="Dismiss install banner"
                onClick={handleDismissBanner}
                className="text-amber-200 hover:bg-amber-400/20 hover:text-amber-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6">
        {!token || !user ? (
          loadingProfile ? (
            <div
              role="status"
              className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-sm text-zinc-400"
            >
              <Loader2 className="h-6 w-6 animate-spin text-amber-400" aria-hidden="true" />
              <span>Loading your workspace...</span>
            </div>
          ) : (
            <div className="mx-auto mt-6 max-w-md">
              <div className="mb-5 flex justify-center">
                <img
                  src="/brand-logo.png?v=2"
                  alt="MukisaIMS"
                  className="h-36 w-auto object-contain drop-shadow-lg"
                />
              </div>
              <Card>
                <CardHeader className="text-center">
                  <CardTitle className="text-xl">Sign in to MukisaIMS</CardTitle>
                </CardHeader>
                <CardContent className="space-y-5">
                  {authError && (
                    <AlertBanner variant="error" onDismiss={() => setAuthError(null)}>
                      {authError}
                    </AlertBanner>
                  )}

                  <form onSubmit={(e) => void handleLogin(e)} className="space-y-4">
                    <div className="space-y-1.5">
                      <Label htmlFor="login-email">Email Address</Label>
                      <Input
                        id="login-email"
                        type="email"
                        autoComplete="email"
                        inputMode="email"
                        required
                        placeholder="you@organization.org"
                        value={email}
                        onChange={(e) => {
                          setEmail(e.target.value);
                          if (authError) setAuthError(null);
                        }}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="login-password">Password</Label>
                      <div className="relative">
                        <Input
                          id="login-password"
                          type={showPassword ? "text" : "password"}
                          autoComplete="current-password"
                          required
                          placeholder="Enter your password"
                          className="pr-12"
                          value={password}
                          onChange={(e) => {
                            setPassword(e.target.value);
                            if (authError) setAuthError(null);
                          }}
                        />
                        <button
                          type="button"
                          aria-label={showPassword ? "Hide password" : "Show password"}
                          onClick={() => setShowPassword((prev) => !prev)}
                          className="absolute right-0 top-0 inline-flex h-full min-w-11 items-center justify-center rounded-r-lg text-zinc-400 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer"
                        >
                          {showPassword ? (
                            <EyeOff className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <Eye className="h-4 w-4" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={signingIn}
                      aria-busy={signingIn}
                    >
                      {signingIn ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                          Signing in...
                        </>
                      ) : (
                        "Sign In"
                      )}
                    </Button>
                  </form>
                </CardContent>
              </Card>
            </div>
          )
        ) : user.role === "ADMIN" ? (
          <AdminDashboard currentUser={user} homeNonce={navSignal.target === "home" ? navSignal.nonce : 0} />
        ) : user.role === "STORE_MANAGER" ? (
          <StoreManagerDashboard
            online={online}
            syncing={syncing}
            queue={queue}
            navigationSignal={navSignal}
            onTriggerSync={runSync}
            onDiscardQueued={handleDiscardQueued}
            onRestoreQueued={handleRestoreQueued}
            onClearRejected={handleClearRejected}
          />
        ) : (
          <RequestorDashboard
            online={online}
            syncing={syncing}
            queue={queue}
            navigationSignal={navSignal}
            onTriggerSync={runSync}
            onDiscardQueued={handleDiscardQueued}
            onRestoreQueued={handleRestoreQueued}
            onClearRejected={handleClearRejected}
          />
        )}
      </main>

      <InstallPwaModal
        open={installModalOpen}
        onClose={() => setInstallModalOpen(false)}
        platform={pwa.platform}
        canPromptNative={pwa.canPromptNative}
        onPromptNative={async () => {
          await promptNativeInstall();
        }}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <AppShell />
  </QueryClientProvider>
);
