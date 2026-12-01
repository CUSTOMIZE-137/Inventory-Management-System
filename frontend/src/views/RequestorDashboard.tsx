import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  History,
  Loader2,
  Minus,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanBarcode,
  Search,
  ShoppingCart,
  Trash2,
  UploadCloud,
} from "lucide-react";
import type { ItemRead } from "../api/types";
import type { QueuedTransaction } from "../db";
import type { NavigationSignal } from "../main";
import {
  enqueueOfflineTransaction,
  loadItemsOfflineFirst,
  loadTransactionsOfflineFirst,
} from "../sync";
import { formatDateTime, formatQty } from "../lib/utils";
import { BarcodeScannerModal } from "../components/BarcodeScannerModal";
import { SyncQueuePanel } from "../components/SyncQueuePanel";
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Select,
  Skeleton,
  TabButton,
  TabList,
} from "../components/ui/primitives";

const CART_DRAFT_STORAGE_KEY = "mukisa_requestor_cart_draft_v1";

interface CartDraft {
  cart: Record<string, number>;
  notes: string;
}

function loadCartDraft(): CartDraft {
  try {
    const raw = window.localStorage.getItem(CART_DRAFT_STORAGE_KEY);
    if (!raw) return { cart: {}, notes: "" };
    const parsed = JSON.parse(raw) as Partial<CartDraft>;
    return {
      cart: parsed.cart && typeof parsed.cart === "object" ? parsed.cart : {},
      notes: typeof parsed.notes === "string" ? parsed.notes : "",
    };
  } catch {
    return { cart: {}, notes: "" };
  }
}

interface RequestorDashboardProps {
  online: boolean;
  syncing: boolean;
  queue: QueuedTransaction[];
  navigationSignal?: NavigationSignal;
  onTriggerSync: () => Promise<void>;
  onDiscardQueued: (key: string) => Promise<void>;
  onRestoreQueued: (entry: QueuedTransaction) => Promise<void>;
  onClearRejected: () => Promise<void>;
}

interface ReceiptItem {
  item_name: string;
  item_sku: string;
  item_unit: string;
  quantity: number;
  previous: number;
  remaining: number;
}

export function RequestorDashboard({
  online,
  syncing,
  queue,
  navigationSignal,
  onTriggerSync,
  onDiscardQueued,
  onRestoreQueued,
  onClearRejected,
}: RequestorDashboardProps) {
  const queryClient = useQueryClient();
  const cartSectionRef = useRef<HTMLDivElement>(null);

  const [activeTab, setActiveTab] = useState<"browse" | "history" | "queue">("browse");
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [inStockOnly, setInStockOnly] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

  const initialDraft = useMemo(() => loadCartDraft(), []);
  const [cart, setCart] = useState<Record<string, number>>(initialDraft.cart);
  const [qtyDrafts, setQtyDrafts] = useState<Record<string, string>>({});
  const [clampHint, setClampHint] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState(initialDraft.notes);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = useState<{
    offline: boolean;
    items: ReceiptItem[];
  } | null>(null);

  useEffect(() => {
    if (!navigationSignal || navigationSignal.nonce === 0) return;
    if (navigationSignal.target === "queue") setActiveTab("queue");
    if (navigationSignal.target === "home") setActiveTab("browse");
  }, [navigationSignal]);

  // Persist cart draft across refreshes and mobile app suspension (Zeigarnik Effect).
  useEffect(() => {
    try {
      const hasContent = Object.keys(cart).length > 0 || notes.trim().length > 0;
      if (hasContent) {
        window.localStorage.setItem(CART_DRAFT_STORAGE_KEY, JSON.stringify({ cart, notes }));
      } else {
        window.localStorage.removeItem(CART_DRAFT_STORAGE_KEY);
      }
    } catch {
      // Ignore restricted storage environments.
    }
  }, [cart, notes]);

  const itemsQuery = useQuery({
    queryKey: ["items"],
    queryFn: loadItemsOfflineFirst,
    retry: false,
  });

  const historyQuery = useQuery({
    queryKey: ["transactions"],
    queryFn: () => loadTransactionsOfflineFirst(100),
    retry: false,
  });

  const items = itemsQuery.data?.items ?? [];
  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const categories = useMemo(
    () => Array.from(new Set(items.map((i) => i.category))).sort(),
    [items]
  );

  const hasActiveFilters = search.trim().length > 0 || categoryFilter !== "ALL" || inStockOnly;
  const clearFilters = () => {
    setSearch("");
    setCategoryFilter("ALL");
    setInStockOnly(false);
  };

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (inStockOnly && Number(item.current_stock) <= 0) return false;
      if (categoryFilter !== "ALL" && item.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        (item.barcode?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [items, search, categoryFilter, inStockOnly]);

  const cartEntries = useMemo(() => {
    return Object.entries(cart)
      .map(([itemId, qty]) => {
        const item = itemById.get(itemId);
        if (!item || qty <= 0) return null;
        return { item, qty };
      })
      .filter((entry): entry is { item: ItemRead; qty: number } => entry !== null);
  }, [cart, itemById]);

  const rejectedCount = useMemo(() => queue.filter((q) => Boolean(q.error)).length, [queue]);

  const clearDraftForItem = (itemId: string) => {
    setQtyDrafts((prev) => {
      if (!(itemId in prev)) return prev;
      const copy = { ...prev };
      delete copy[itemId];
      return copy;
    });
  };

  const setCartQty = (item: ItemRead, nextQty: number) => {
    const maxAvail = Number(item.current_stock);
    clearDraftForItem(item.id);
    if (!Number.isFinite(nextQty) || nextQty <= 0) {
      setCart((prev) => {
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      });
      setClampHint((prev) => {
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      });
      return;
    }
    if (nextQty > maxAvail) {
      setCart((prev) => ({ ...prev, [item.id]: maxAvail }));
      setClampHint((prev) => ({
        ...prev,
        [item.id]: `Max available is ${formatQty(maxAvail)} ${item.unit}`,
      }));
      return;
    }
    setCart((prev) => ({ ...prev, [item.id]: nextQty }));
    setClampHint((prev) => {
      if (!(item.id in prev)) return prev;
      const copy = { ...prev };
      delete copy[item.id];
      return copy;
    });
  };

  // Postel's Law: let users type freely (including backspacing to empty or typing "0.")
  // and only normalize/clamp on blur or Enter.
  const handleQtyDraftChange = (item: ItemRead, raw: string) => {
    if (raw === "" || /^\d*\.?\d*$/.test(raw)) {
      setQtyDrafts((prev) => ({ ...prev, [item.id]: raw }));
      const parsed = Number(raw);
      if (raw !== "" && Number.isFinite(parsed) && parsed > 0) {
        const maxAvail = Number(item.current_stock);
        if (parsed <= maxAvail) {
          setCart((prev) => ({ ...prev, [item.id]: parsed }));
          setClampHint((prev) => {
            if (!(item.id in prev)) return prev;
            const copy = { ...prev };
            delete copy[item.id];
            return copy;
          });
        }
      }
    }
  };

  const commitQtyDraft = (item: ItemRead) => {
    const raw = qtyDrafts[item.id];
    if (raw === undefined) return;
    const trimmed = raw.trim();
    if (trimmed === "") {
      // Empty on blur restores current cart value rather than unexpectedly deleting the row.
      clearDraftForItem(item.id);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      clearDraftForItem(item.id);
      return;
    }
    setCartQty(item, parsed);
  };

  const handleBarcodeDetected = (code: string) => {
    const matched = items.find(
      (i) =>
        i.barcode?.toLowerCase() === code.toLowerCase() ||
        i.sku.toLowerCase() === code.toLowerCase()
    );
    if (!matched) {
      setError(`No store item matches barcode "${code}".`);
      return;
    }
    setError(null);
    setSearch(matched.sku);
    if (Number(matched.current_stock) <= 0) {
      setError(`${matched.name} (${matched.sku}) is currently out of stock.`);
      return;
    }
    const currentInCart = cart[matched.id] ?? 0;
    setCartQty(matched, currentInCart + 1);
  };

  const handleSubmitTakeOut = async (event: FormEvent) => {
    event.preventDefault();
    if (cartEntries.length === 0) return;

    for (const { item, qty } of cartEntries) {
      if (qty > Number(item.current_stock)) {
        setError(
          `Cannot take out ${formatQty(qty)} ${item.unit} of ${item.name}: only ${formatQty(item.current_stock)} available.`
        );
        return;
      }
    }

    setError(null);
    setSubmitting(true);
    const receiptItems: ReceiptItem[] = [];

    try {
      for (const { item, qty } of cartEntries) {
        const queued = await enqueueOfflineTransaction({
          item,
          transaction_type: "STOCK_OUT",
          quantity: qty,
          notes: notes.trim() || "Store take-out",
        });
        receiptItems.push({
          item_name: queued.item_name,
          item_sku: queued.item_sku,
          item_unit: queued.item_unit,
          quantity: qty,
          previous: queued.previous_stock_preview,
          remaining: queued.remaining_stock_preview,
        });
      }

      setCart({});
      setQtyDrafts({});
      setClampHint({});
      setNotes("");
      setLastReceipt({ offline: !online, items: receiptItems });

      await queryClient.invalidateQueries({ queryKey: ["items"] });
      if (online) {
        await onTriggerSync();
        await queryClient.invalidateQueries({ queryKey: ["transactions"] });
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to record stock take-out. Please try again."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const scrollToCart = () => {
    cartSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className={`space-y-6 ${activeTab === "browse" && cartEntries.length > 0 ? "pb-24 lg:pb-0" : ""}`}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-sky-300">
            Store Issue &amp; Stock Lookup
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-zinc-50">
            Available Store Stock
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Browse live stock levels, scan item barcodes, and take out supplies with automatic
            remaining-stock calculation.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" onClick={() => setScannerOpen(true)}>
            <ScanBarcode className="h-4 w-4 text-amber-400" aria-hidden="true" />
            Scan Barcode
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={itemsQuery.isFetching}
            onClick={() => void queryClient.invalidateQueries({ queryKey: ["items"] })}
          >
            <RefreshCw
              className={`h-4 w-4 ${itemsQuery.isFetching ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <AlertBanner variant="error" onDismiss={() => setError(null)}>
          {error}
        </AlertBanner>
      )}

      {itemsQuery.isError && (
        <AlertBanner
          variant="error"
          action={
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void itemsQuery.refetch()}
            >
              Retry
            </Button>
          }
        >
          Unable to load store stock:{" "}
          {itemsQuery.error instanceof Error ? itemsQuery.error.message : "Network error."}
        </AlertBanner>
      )}

      {lastReceipt && (
        <AlertBanner
          variant="success"
          onDismiss={() => setLastReceipt(null)}
          action={
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setActiveTab(lastReceipt.offline ? "queue" : "history");
                setLastReceipt(null);
              }}
            >
              {lastReceipt.offline ? "View Queue" : "View History"}
            </Button>
          }
        >
          <div className="space-y-2">
            <strong className="block text-sm font-semibold text-emerald-100">
              {lastReceipt.offline
                ? "Take-out saved offline (queued for automatic sync)"
                : "Stock take-out recorded & synced"}
            </strong>
            <ul className="space-y-1 text-xs text-emerald-100/90">
              {lastReceipt.items.map((r) => (
                <li key={r.item_sku} className="font-mono">
                  {r.item_name} ({r.item_sku}): took -{formatQty(r.quantity)} {r.item_unit} ·{" "}
                  {formatQty(r.previous)} →{" "}
                  <strong>
                    {formatQty(r.remaining)} {r.item_unit}
                  </strong>{" "}
                  remaining
                </li>
              ))}
            </ul>
          </div>
        </AlertBanner>
      )}

      {/* Semantic ARIA Tab Navigation */}
      <TabList label="Requestor workspace sections">
        <TabButton selected={activeTab === "browse"} onClick={() => setActiveTab("browse")}>
          <Package className="h-4 w-4" aria-hidden="true" />
          <span>Browse &amp; Take Out</span>
          <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300">
            {items.length}
          </span>
        </TabButton>
        <TabButton selected={activeTab === "history"} onClick={() => setActiveTab("history")}>
          <History className="h-4 w-4" aria-hidden="true" />
          <span>My History</span>
          <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300">
            {historyQuery.data?.length ?? 0}
          </span>
        </TabButton>
        <TabButton selected={activeTab === "queue"} onClick={() => setActiveTab("queue")}>
          <UploadCloud className="h-4 w-4" aria-hidden="true" />
          <span>Sync Queue</span>
          {queue.length > 0 && (
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-bold ${
                rejectedCount > 0
                  ? "bg-red-500/20 text-red-300"
                  : "bg-amber-400/20 text-amber-300"
              }`}
            >
              {queue.length}
            </span>
          )}
        </TabButton>
      </TabList>

      {activeTab === "browse" && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {/* Left 2 columns: Available Stock Grid */}
          <div className="space-y-4 lg:col-span-2">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
                  aria-hidden="true"
                />
                <Input
                  aria-label="Search store items"
                  className="pl-9"
                  placeholder="Search item name, SKU, or barcode..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <Select
                aria-label="Filter category"
                className="sm:w-48"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
              >
                <option value="ALL">All Categories</option>
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </Select>
              <Button
                type="button"
                size="sm"
                variant={inStockOnly ? "secondary" : "outline"}
                aria-pressed={inStockOnly}
                className={inStockOnly ? "border-emerald-500/50 text-emerald-300" : ""}
                onClick={() => setInStockOnly((prev) => !prev)}
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                In Stock Only
              </Button>
            </div>

            {itemsQuery.isLoading ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" aria-label="Loading items">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <Card key={idx}>
                    <CardContent className="space-y-3 pt-5">
                      <div className="flex justify-between gap-2">
                        <div className="space-y-2 flex-1">
                          <Skeleton className="h-3 w-20" />
                          <Skeleton className="h-5 w-3/4" />
                        </div>
                        <Skeleton className="h-5 w-16 rounded-full" />
                      </div>
                      <Skeleton className="h-10 w-full" />
                      <Skeleton className="h-10 w-full" />
                    </CardContent>
                  </Card>
                ))}
              </div>
            ) : filteredItems.length === 0 ? (
              <Card>
                <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
                  <p className="text-sm text-zinc-300">
                    {hasActiveFilters
                      ? "No store items match your current filters."
                      : "No items are currently listed in the store catalog."}
                  </p>
                  {hasActiveFilters && (
                    <Button type="button" size="sm" variant="outline" onClick={clearFilters}>
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      Clear filters
                    </Button>
                  )}
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {filteredItems.map((item) => {
                  const avail = Number(item.current_stock);
                  const inCart = cart[item.id] ?? 0;
                  const draftVal = qtyDrafts[item.id];
                  const remainingPreview = Math.max(0, avail - inCart);
                  const outOfStock = avail <= 0;

                  return (
                    <Card
                      key={item.id}
                      className={`transition-colors ${inCart > 0 ? "border-amber-400/70 bg-amber-400/5" : ""}`}
                    >
                      <CardContent className="flex h-full flex-col justify-between gap-4 pt-5">
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-mono text-xs text-zinc-400">{item.sku}</span>
                              <h3 className="font-semibold leading-snug text-zinc-100">
                                {item.name}
                              </h3>
                            </div>
                            {outOfStock ? (
                              <Badge variant="danger">Out</Badge>
                            ) : item.is_low_stock ? (
                              <Badge variant="warning">Low</Badge>
                            ) : (
                              <Badge variant="success">Available</Badge>
                            )}
                          </div>

                          <div className="flex items-baseline justify-between rounded-lg bg-zinc-950/70 px-3 py-2">
                            <span className="text-xs text-zinc-400">{item.category}</span>
                            <div className="text-right font-mono">
                              <span className="text-base font-bold text-zinc-50">
                                {formatQty(avail)}
                              </span>{" "}
                              <span className="text-xs text-zinc-400">{item.unit}</span>
                            </div>
                          </div>

                          {inCart > 0 && (
                            <p className="font-mono text-xs text-amber-300">
                              After take-out: {formatQty(avail)} → {formatQty(remainingPreview)}{" "}
                              {item.unit}
                            </p>
                          )}
                          {clampHint[item.id] && (
                            <p className="text-xs text-amber-200">{clampHint[item.id]}</p>
                          )}
                        </div>

                        <div>
                          {inCart === 0 ? (
                            <Button
                              type="button"
                              size="sm"
                              className="w-full"
                              variant="secondary"
                              disabled={outOfStock}
                              onClick={() => setCartQty(item, 1)}
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                              {outOfStock ? "Out of Stock" : "Add to Take-Out"}
                            </Button>
                          ) : (
                            <div className="flex items-stretch overflow-hidden rounded-lg border border-zinc-700 bg-zinc-950">
                              <button
                                type="button"
                                aria-label={`Decrease quantity for ${item.name}`}
                                onClick={() => setCartQty(item, inCart - 1)}
                                className="inline-flex min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 items-center justify-center border-r border-zinc-700 text-zinc-200 transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-400 cursor-pointer"
                              >
                                <Minus className="h-4 w-4" aria-hidden="true" />
                              </button>
                              <input
                                type="text"
                                inputMode="decimal"
                                aria-label={`Quantity for ${item.name}`}
                                className="min-h-11 sm:min-h-9 w-full min-w-0 bg-transparent px-2 text-center font-mono text-sm text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-400"
                                value={draftVal !== undefined ? draftVal : String(inCart)}
                                onChange={(e) => handleQtyDraftChange(item, e.target.value)}
                                onBlur={() => commitQtyDraft(item)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    commitQtyDraft(item);
                                  }
                                }}
                              />
                              <button
                                type="button"
                                aria-label={`Increase quantity for ${item.name}`}
                                disabled={inCart >= avail}
                                onClick={() => setCartQty(item, inCart + 1)}
                                className="inline-flex min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 items-center justify-center border-l border-zinc-700 text-zinc-200 transition-colors hover:bg-zinc-800 disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-400 cursor-pointer"
                              >
                                <Plus className="h-4 w-4" aria-hidden="true" />
                              </button>
                            </div>
                          )}
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right column: Sticky Take-Out Cart (flattened Common Region) */}
          <div ref={cartSectionRef} id="takeout-cart" className="scroll-mt-24">
            <Card className="sticky top-20">
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-2">
                    <ShoppingCart className="h-4 w-4 text-amber-400" aria-hidden="true" />
                    Take-Out Cart
                  </CardTitle>
                  <div className="flex items-center gap-1.5">
                    {cartEntries.length > 0 && (
                      <span className="text-[11px] text-zinc-400">Draft saved</span>
                    )}
                    <Badge variant="requestor">{cartEntries.length} item(s)</Badge>
                  </div>
                </div>
                <CardDescription>
                  Live remaining stock is calculated automatically before and after submission.
                </CardDescription>
              </CardHeader>

              <CardContent>
                {cartEntries.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-zinc-800 py-8 text-center text-xs text-zinc-400">
                    Select items from the grid or scan a barcode to start a take-out.
                  </p>
                ) : (
                  <form onSubmit={(e) => void handleSubmitTakeOut(e)} className="space-y-4">
                    <div className="divide-y divide-zinc-800">
                      {cartEntries.map(({ item, qty }) => {
                        const avail = Number(item.current_stock);
                        const after = Math.max(0, avail - qty);
                        return (
                          <div key={item.id} className="space-y-1.5 py-3 first:pt-0">
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium text-zinc-100">
                                  {item.name}
                                </p>
                                <p className="font-mono text-xs text-zinc-400">
                                  Taking -{formatQty(qty)} {item.unit}
                                </p>
                              </div>
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                className="shrink-0 text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
                                aria-label={`Remove ${item.name} from cart`}
                                onClick={() => setCartQty(item, 0)}
                              >
                                <Trash2 className="h-4 w-4" aria-hidden="true" />
                              </Button>
                            </div>
                            <div className="flex items-center justify-between font-mono text-xs text-zinc-400">
                              <span>Remaining after take-out:</span>
                              <span>
                                {formatQty(avail)} →{" "}
                                <strong
                                  className={
                                    after <= item.reorder_level
                                      ? "text-amber-300"
                                      : "text-emerald-300"
                                  }
                                >
                                  {formatQty(after)} {item.unit}
                                </strong>
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="space-y-1.5 border-t border-zinc-800 pt-4">
                      <Label htmlFor="takeout-notes">Purpose / Destination (optional)</Label>
                      <Input
                        id="takeout-notes"
                        placeholder="e.g. Clinic Ward A daily issue"
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                      />
                    </div>

                    <Button
                      type="submit"
                      className="w-full"
                      disabled={submitting}
                      aria-busy={submitting}
                    >
                      {submitting ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                          Recording...
                        </>
                      ) : online ? (
                        `Confirm Take-Out (${cartEntries.length})`
                      ) : (
                        `Queue Take-Out Offline (${cartEntries.length})`
                      )}
                    </Button>
                  </form>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {activeTab === "history" && (
        <Card>
          <CardHeader>
            <CardTitle>My Personal Take-Out History</CardTitle>
            <CardDescription>
              Read-only ledger of all stock take-outs recorded under your account.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {historyQuery.isError ? (
              <AlertBanner
                variant="error"
                action={
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void historyQuery.refetch()}
                  >
                    Retry
                  </Button>
                }
              >
                Unable to load your take-out history.
              </AlertBanner>
            ) : historyQuery.isLoading ? (
              <div className="space-y-3" aria-label="Loading history">
                {Array.from({ length: 5 }).map((_, idx) => (
                  <Skeleton key={idx} className="h-12 w-full" />
                ))}
              </div>
            ) : (historyQuery.data ?? []).length === 0 ? (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <p className="text-sm text-zinc-400">
                  You have not recorded any stock take-outs yet.
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setActiveTab("browse")}
                >
                  Browse Available Stock
                </Button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-zinc-800 text-xs uppercase text-zinc-400">
                    <tr>
                      <th className="py-3 pr-4">Date</th>
                      <th className="py-3 pr-4">Item</th>
                      <th className="py-3 pr-4">Taken Out</th>
                      <th className="py-3 pr-4">Remaining Snapshot</th>
                      <th className="py-3">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/80">
                    {(historyQuery.data ?? []).map((tx) => (
                      <tr key={tx.id} className="hover:bg-zinc-800/30">
                        <td className="whitespace-nowrap py-3 pr-4 text-xs text-zinc-400">
                          {formatDateTime(tx.created_at)}
                        </td>
                        <td className="py-3 pr-4">
                          <div className="font-medium text-zinc-100">{tx.item_name}</div>
                          <div className="font-mono text-xs text-zinc-400">{tx.item_sku}</div>
                        </td>
                        <td className="py-3 pr-4 font-mono text-xs font-semibold text-amber-300">
                          -{formatQty(tx.quantity)} {tx.item_unit}
                        </td>
                        <td className="whitespace-nowrap py-3 pr-4 font-mono text-xs text-zinc-300">
                          {formatQty(tx.previous_stock)} →{" "}
                          <strong className="text-zinc-100">
                            {formatQty(tx.remaining_stock)} {tx.item_unit}
                          </strong>
                        </td>
                        <td className="py-3 text-xs text-zinc-400">{tx.notes || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {activeTab === "queue" && (
        <SyncQueuePanel
          queue={queue}
          online={online}
          syncing={syncing}
          onSyncNow={() => void onTriggerSync()}
          onDiscard={(key) => void onDiscardQueued(key)}
          onRestore={(entry) => void onRestoreQueued(entry)}
          onClearRejected={() => void onClearRejected()}
        />
      )}

      {/* Mobile Sticky Bottom Cart Bar (Pareto + Fitts + Zeigarnik) */}
      {activeTab === "browse" && cartEntries.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-zinc-800 bg-zinc-950/95 px-4 py-3 backdrop-blur-md safe-bottom lg:hidden">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-zinc-50">
                {cartEntries.length} {cartEntries.length === 1 ? "item" : "items"} in Take-Out Cart
              </p>
              <p className="text-xs text-zinc-400">Draft saved · tap to review &amp; confirm</p>
            </div>
            <Button type="button" onClick={scrollToCart}>
              <ShoppingCart className="h-4 w-4" aria-hidden="true" />
              Review Cart
            </Button>
          </div>
        </div>
      )}

      <BarcodeScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={handleBarcodeDetected}
      />
    </div>
  );
}
