import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowDownToLine,
  ChevronRight,
  ClipboardCheck,
  Edit3,
  History,
  Loader2,
  Package,
  PackagePlus,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanBarcode,
  Search,
  UploadCloud,
} from "lucide-react";
import { authHeaders, formatNetworkError, parseErrorDetail } from "../auth";
import type { ItemRead } from "../api/types";
import type { QueuedTransaction } from "../db";
import type { NavigationSignal } from "../main";
import {
  enqueueOfflineTransaction,
  loadItemsOfflineFirst,
  loadTransactionsOfflineFirst,
} from "../sync";
import { formatDateTime, formatQty, formatTransactionType } from "../lib/utils";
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
  Modal,
  Select,
  Skeleton,
  TabButton,
  TabList,
} from "../components/ui/primitives";

interface StoreManagerDashboardProps {
  online: boolean;
  syncing: boolean;
  queue: QueuedTransaction[];
  navigationSignal?: NavigationSignal;
  onTriggerSync: () => Promise<void>;
  onDiscardQueued: (key: string) => Promise<void>;
  onRestoreQueued: (entry: QueuedTransaction) => Promise<void>;
  onClearRejected: () => Promise<void>;
}

export function StoreManagerDashboard({
  online,
  syncing,
  queue,
  navigationSignal,
  onTriggerSync,
  onDiscardQueued,
  onRestoreQueued,
  onClearRejected,
}: StoreManagerDashboardProps) {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<"catalog" | "ledger" | "queue">("catalog");
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const [lastCreatedItem, setLastCreatedItem] = useState<ItemRead | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unmatchedBarcode, setUnmatchedBarcode] = useState<string | null>(null);

  // Create / Edit item modal
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ItemRead | null>(null);
  const [sku, setSku] = useState("");
  const [barcode, setBarcode] = useState("");
  const [name, setName] = useState("");
  const [category, setCategory] = useState("General");
  const [unit, setUnit] = useState("pcs");
  const [reorderLevel, setReorderLevel] = useState("5");
  const [savingItem, setSavingItem] = useState(false);
  const [itemModalError, setItemModalError] = useState<string | null>(null);

  // Stock-In modal
  const [stockInItem, setStockInItem] = useState<ItemRead | null>(null);
  const [stockInQty, setStockInQty] = useState("10");
  const [stockSource, setStockSource] = useState<"purchased" | "donated">("purchased");
  const [stockInNotes, setStockInNotes] = useState("");
  const [stockInError, setStockInError] = useState<string | null>(null);
  const [submittingTx, setSubmittingTx] = useState(false);

  // Adjustment (Verified Count) modal
  const [adjustItem, setAdjustItem] = useState<ItemRead | null>(null);
  const [countedStock, setCountedStock] = useState("");
  const [adjustNotes, setAdjustNotes] = useState("");
  const [adjustError, setAdjustError] = useState<string | null>(null);

  useEffect(() => {
    if (!navigationSignal || navigationSignal.nonce === 0) return;
    if (navigationSignal.target === "queue") setActiveTab("queue");
    if (navigationSignal.target === "home") setActiveTab("catalog");
  }, [navigationSignal]);

  const itemsQuery = useQuery({
    queryKey: ["items"],
    queryFn: loadItemsOfflineFirst,
    retry: false,
  });

  const ledgerQuery = useQuery({
    queryKey: ["transactions"],
    queryFn: () => loadTransactionsOfflineFirst(150),
    retry: false,
  });

  const items = itemsQuery.data?.items ?? [];
  const categories = useMemo(
    () => Array.from(new Set(items.map((i) => i.category))).sort(),
    [items]
  );

  const lowStockItems = useMemo(() => items.filter((i) => i.is_low_stock), [items]);
  const totalUnits = useMemo(
    () => items.reduce((sum, i) => sum + Number(i.current_stock), 0),
    [items]
  );
  const rejectedCount = useMemo(() => queue.filter((q) => Boolean(q.error)).length, [queue]);

  const hasActiveFilters = search.trim().length > 0 || categoryFilter !== "ALL" || lowStockOnly;
  const clearFilters = () => {
    setSearch("");
    setCategoryFilter("ALL");
    setLowStockOnly(false);
  };

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (lowStockOnly && !item.is_low_stock) return false;
      if (categoryFilter !== "ALL" && item.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        (item.barcode?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [items, search, categoryFilter, lowStockOnly]);

  const refreshData = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["items"] }),
      queryClient.invalidateQueries({ queryKey: ["transactions"] }),
    ]);
  };

  const openCreateModal = (prefillBarcode = "") => {
    setEditingItem(null);
    setSku("");
    setBarcode(prefillBarcode);
    setName("");
    setCategory("General");
    setUnit("pcs");
    setReorderLevel("5");
    setItemModalError(null);
    setItemModalOpen(true);
  };

  const openEditModal = (item: ItemRead) => {
    setEditingItem(item);
    setSku(item.sku);
    setBarcode(item.barcode ?? "");
    setName(item.name);
    setCategory(item.category);
    setUnit(item.unit);
    setReorderLevel(String(item.reorder_level));
    setItemModalError(null);
    setItemModalOpen(true);
  };

  const openStockInModal = (item: ItemRead) => {
    setStockInItem(item);
    setStockInQty("10");
    setStockSource("purchased");
    setStockInNotes("");
    setStockInError(null);
  };

  const openAdjustModal = (item: ItemRead) => {
    setAdjustItem(item);
    setCountedStock(String(item.current_stock));
    setAdjustNotes("");
    setAdjustError(null);
  };

  const handleSaveItem = async (event: FormEvent) => {
    event.preventDefault();
    setItemModalError(null);
    setNotice(null);
    setLastCreatedItem(null);
    setSavingItem(true);
    try {
      const payload = {
        sku: sku.trim().toUpperCase(),
        barcode: barcode.trim() || null,
        name: name.trim(),
        category: category.trim() || "General",
        unit: unit.trim() || "pcs",
        reorder_level: Math.max(0, Number.parseInt(reorderLevel || "5", 10)),
      };
      const url = editingItem ? `/api/v1/items/${editingItem.id}` : "/api/v1/items";
      const response = await fetch(url, {
        method: editingItem ? "PATCH" : "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error(await parseErrorDetail(response));
      const saved = (await response.json()) as ItemRead;
      setItemModalOpen(false);
      setUnmatchedBarcode(null);
      setError(null);
      if (!editingItem) {
        setLastCreatedItem(saved);
        setNotice(`Created catalog item ${payload.name} (${payload.sku}).`);
      } else {
        setNotice(`Updated catalog details for ${payload.name}.`);
      }
      await refreshData();
    } catch (err) {
      setItemModalError(
        formatNetworkError(err, "Unable to save catalog item (requires online connection).")
      );
    } finally {
      setSavingItem(false);
    }
  };

  const handleStockInSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!stockInItem) return;
    const qty = Number(stockInQty);
    if (!Number.isFinite(qty) || qty <= 0) {
      setStockInError("Quantity to add must be greater than zero.");
      return;
    }
    setStockInError(null);
    setNotice(null);
    setLastCreatedItem(null);
    setSubmittingTx(true);
    try {
      const queued = await enqueueOfflineTransaction({
        item: stockInItem,
        transaction_type: "STOCK_IN",
        quantity: qty,
        stock_source: stockSource,
        notes: stockInNotes || "Incoming stock intake",
      });
      setStockInItem(null);
      setStockInQty("10");
      setStockSource("purchased");
      setStockInNotes("");
      await refreshData();
      if (online) {
        await onTriggerSync();
        setNotice(
          `Added +${formatQty(qty)} ${queued.item_unit} to ${queued.item_name}. New balance: ${formatQty(queued.remaining_stock_preview)} ${queued.item_unit}.`
        );
      } else {
        setNotice(
          `Saved offline: +${formatQty(qty)} ${queued.item_unit} for ${queued.item_name} (will auto-sync when online).`
        );
      }
    } catch (err) {
      setStockInError(err instanceof Error ? err.message : "Unable to record incoming stock.");
    } finally {
      setSubmittingTx(false);
    }
  };

  const handleAdjustmentSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!adjustItem) return;
    const target = Number(countedStock);
    if (!Number.isFinite(target) || target < 0) {
      setAdjustError("Verified count must be zero or greater.");
      return;
    }
    if (target === Number(adjustItem.current_stock)) {
      setAdjustError("Verified count matches current stock; no adjustment needed.");
      return;
    }
    setAdjustError(null);
    setNotice(null);
    setLastCreatedItem(null);
    setSubmittingTx(true);
    try {
      const queued = await enqueueOfflineTransaction({
        item: adjustItem,
        transaction_type: "ADJUSTMENT",
        counted_stock: target,
        notes: adjustNotes || "Verified physical stock count",
      });
      setAdjustItem(null);
      setCountedStock("");
      setAdjustNotes("");
      await refreshData();
      if (online) {
        await onTriggerSync();
        setNotice(
          `Reconciled ${queued.item_name} from ${formatQty(queued.previous_stock_preview)} to ${formatQty(queued.remaining_stock_preview)} ${queued.item_unit}.`
        );
      } else {
        setNotice(
          `Saved count adjustment offline for ${queued.item_name} (new balance: ${formatQty(queued.remaining_stock_preview)} ${queued.item_unit}).`
        );
      }
    } catch (err) {
      setAdjustError(err instanceof Error ? err.message : "Unable to save count adjustment.");
    } finally {
      setSubmittingTx(false);
    }
  };

  const handleBarcodeDetected = (code: string) => {
    const matched = items.find(
      (i) =>
        i.barcode?.toLowerCase() === code.toLowerCase() ||
        i.sku.toLowerCase() === code.toLowerCase()
    );
    if (matched) {
      setError(null);
      setUnmatchedBarcode(null);
      setSearch(matched.sku);
      openStockInModal(matched);
      setNotice(`Scanned ${matched.name} (${matched.sku}) — ready to add stock.`);
    } else {
      setSearch(code);
      setUnmatchedBarcode(code);
      setError(`No catalog item matches barcode "${code}".`);
    }
  };

  const stockInPreviewNew = stockInItem
    ? Number(stockInItem.current_stock) + Math.max(0, Number(stockInQty) || 0)
    : 0;

  const adjustDelta = adjustItem
    ? (Number(countedStock) || 0) - Number(adjustItem.current_stock)
    : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-amber-300">
            Store Operations &amp; Stock Intake
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-zinc-50">
            Inventory Control Dashboard
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Manage catalog items, record incoming stock, verify physical counts, and monitor low
            stock.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" onClick={() => setScannerOpen(true)}>
            <ScanBarcode className="h-4 w-4" aria-hidden="true" />
            Scan Barcode
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={itemsQuery.isFetching}
            onClick={() => void refreshData()}
          >
            <RefreshCw
              className={`h-4 w-4 ${itemsQuery.isFetching ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh
          </Button>
          <Button
            type="button"
            disabled={!online}
            title={!online ? "Creating new items requires an online connection" : undefined}
            onClick={() => openCreateModal()}
          >
            <PackagePlus className="h-4 w-4" aria-hidden="true" />
            New Item
          </Button>
        </div>
      </div>

      {notice && (
        <AlertBanner
          variant="success"
          onDismiss={() => {
            setNotice(null);
            setLastCreatedItem(null);
          }}
          action={
            lastCreatedItem ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  openStockInModal(lastCreatedItem);
                  setLastCreatedItem(null);
                }}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add Initial Stock
              </Button>
            ) : undefined
          }
        >
          {notice}
        </AlertBanner>
      )}

      {error && (
        <AlertBanner
          variant="error"
          onDismiss={() => {
            setError(null);
            setUnmatchedBarcode(null);
          }}
          action={
            unmatchedBarcode && online ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => openCreateModal(unmatchedBarcode)}
              >
                <PackagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                Register Item
              </Button>
            ) : undefined
          }
        >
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
          Unable to load catalog:{" "}
          {itemsQuery.error instanceof Error ? itemsQuery.error.message : "Network error."}
        </AlertBanner>
      )}

      {/* KPI Cards — Static readouts clearly distinguished from semantic interactive button cards */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card>
          <CardContent className="pt-5">
            <div className="flex items-center justify-between text-xs font-medium text-zinc-400">
              <span>Catalog Items</span>
              <Package className="h-4 w-4 text-amber-400" aria-hidden="true" />
            </div>
            <p className="mt-2 text-2xl font-bold text-zinc-50">{items.length}</p>
            <p className="mt-1 text-xs text-zinc-400">{categories.length} categories</p>
          </CardContent>
        </Card>

        <button
          type="button"
          aria-pressed={lowStockOnly}
          onClick={() => {
            setActiveTab("catalog");
            setLowStockOnly((prev) => !prev);
          }}
          className={`group rounded-xl border bg-zinc-900/90 p-5 text-left shadow-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer ${
            lowStockOnly
              ? "border-amber-400 bg-amber-400/10"
              : "border-zinc-700/80 hover:border-amber-400/60 hover:bg-zinc-800/70"
          }`}
        >
          <div className="flex items-center justify-between text-xs font-medium text-zinc-300">
            <span>Low-Stock Alerts</span>
            <AlertTriangle className="h-4 w-4 text-amber-400" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-amber-300">{lowStockItems.length}</p>
          <p className="mt-1 flex items-center justify-between text-xs text-amber-200/80">
            <span>{lowStockOnly ? "Filtering low stock" : "Filter alerts"}</span>
            <ChevronRight
              className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </p>
        </button>

        <Card>
          <CardContent className="pt-5">
            <div className="flex items-center justify-between text-xs font-medium text-zinc-400">
              <span>Total Units in Store</span>
              <ArrowDownToLine className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            </div>
            <p className="mt-2 text-2xl font-bold text-zinc-50">{formatQty(totalUnits)}</p>
            <p className="mt-1 text-xs text-zinc-400">Live calculated balance</p>
          </CardContent>
        </Card>

        <button
          type="button"
          onClick={() => setActiveTab("queue")}
          className={`group rounded-xl border bg-zinc-900/90 p-5 text-left shadow-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer ${
            rejectedCount > 0
              ? "border-red-500/50 bg-red-500/10 hover:border-red-400"
              : activeTab === "queue"
                ? "border-sky-400/70 bg-sky-500/10"
                : "border-zinc-700/80 hover:border-sky-400/60 hover:bg-zinc-800/70"
          }`}
        >
          <div className="flex items-center justify-between text-xs font-medium text-zinc-300">
            <span>Offline Queue</span>
            <UploadCloud
              className={`h-4 w-4 ${rejectedCount > 0 ? "text-red-400" : "text-sky-400"}`}
              aria-hidden="true"
            />
          </div>
          <p className="mt-2 text-2xl font-bold text-zinc-50">{queue.length}</p>
          <p className="mt-1 flex items-center justify-between text-xs text-zinc-300">
            <span>
              {rejectedCount > 0
                ? `${rejectedCount} failed — review`
                : queue.length === 0
                  ? "All synced"
                  : "Open sync queue"}
            </span>
            <ChevronRight
              className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </p>
        </button>
      </div>

      {/* Semantic ARIA Tab Navigation */}
      <TabList label="Store Manager workspace sections">
        <TabButton selected={activeTab === "catalog"} onClick={() => setActiveTab("catalog")}>
          <Package className="h-4 w-4" aria-hidden="true" />
          <span>Inventory Catalog</span>
          <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300">
            {items.length}
          </span>
        </TabButton>
        <TabButton selected={activeTab === "ledger"} onClick={() => setActiveTab("ledger")}>
          <History className="h-4 w-4" aria-hidden="true" />
          <span>Movement Ledger</span>
          <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300">
            {ledgerQuery.data?.length ?? 0}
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

      {activeTab === "catalog" && (
        <Card>
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle>Store Catalog &amp; Live Stock</CardTitle>
              <CardDescription>
                {itemsQuery.data?.fromCache
                  ? "Showing locally cached catalog saved on this device."
                  : "Live balances calculated automatically from the immutable ledger."}
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 sm:flex-initial">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
                  aria-hidden="true"
                />
                <Input
                  aria-label="Search catalog items"
                  className="w-full pl-9 text-xs sm:w-56"
                  placeholder="Search SKU, name, barcode..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <Select
                aria-label="Filter category"
                className="w-full text-xs sm:w-40"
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
                variant={lowStockOnly ? "secondary" : "outline"}
                aria-pressed={lowStockOnly}
                className={lowStockOnly ? "border-amber-400/70 text-amber-300" : ""}
                onClick={() => setLowStockOnly((prev) => !prev)}
              >
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                Low Stock
              </Button>
            </div>
          </CardHeader>

          <CardContent>
            {itemsQuery.isLoading ? (
              <div className="space-y-3" aria-label="Loading catalog">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <Skeleton key={idx} className="h-14 w-full" />
                ))}
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <p className="text-sm text-zinc-300">
                  {hasActiveFilters
                    ? "No items match your current filters."
                    : "Your store catalog is empty."}
                </p>
                {hasActiveFilters ? (
                  <Button type="button" size="sm" variant="outline" onClick={clearFilters}>
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Clear filters
                  </Button>
                ) : (
                  online && (
                    <Button type="button" size="sm" onClick={() => openCreateModal()}>
                      <PackagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                      Register First Item
                    </Button>
                  )
                )}
              </div>
            ) : (
              <>
                {/* Mobile Card List (Pareto + Fitts — zero horizontal scrolling on phones) */}
                <div className="space-y-3 md:hidden">
                  {filteredItems.map((item) => (
                    <div
                      key={item.id}
                      className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-zinc-100">{item.name}</p>
                          <p className="font-mono text-xs text-zinc-400">
                            {item.sku}
                            {item.barcode ? ` · BC: ${item.barcode}` : ""}
                          </p>
                          <p className="mt-0.5 text-xs text-zinc-400">{item.category}</p>
                        </div>
                        {Number(item.current_stock) <= 0 ? (
                          <Badge variant="danger">Out</Badge>
                        ) : item.is_low_stock ? (
                          <Badge variant="warning">Low</Badge>
                        ) : (
                          <Badge variant="success">Healthy</Badge>
                        )}
                      </div>

                      <div className="flex items-baseline justify-between text-xs text-zinc-400">
                        <div>
                          <span className="font-mono text-lg font-bold text-zinc-50">
                            {formatQty(item.current_stock)}
                          </span>{" "}
                          <span>{item.unit} on hand</span>
                        </div>
                        <span>
                          Reorder at {item.reorder_level} {item.unit}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 pt-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="success-outline"
                          className="flex-1"
                          onClick={() => openStockInModal(item)}
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          Add Stock
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="flex-1"
                          onClick={() => openAdjustModal(item)}
                        >
                          <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                          Count
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          disabled={!online}
                          aria-label={`Edit ${item.name}`}
                          onClick={() => openEditModal(item)}
                        >
                          <Edit3 className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Desktop Table */}
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-zinc-800 text-xs uppercase text-zinc-400">
                      <tr>
                        <th className="py-3 pr-4">Item / SKU</th>
                        <th className="py-3 pr-4">Category</th>
                        <th className="py-3 pr-4">Live Stock</th>
                        <th className="py-3 pr-4">Reorder Level</th>
                        <th className="py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/80">
                      {filteredItems.map((item) => (
                        <tr key={item.id} className="hover:bg-zinc-800/30">
                          <td className="py-3 pr-4">
                            <div className="font-medium text-zinc-100">{item.name}</div>
                            <div className="font-mono text-xs text-zinc-400">
                              {item.sku}
                              {item.barcode ? ` · BC: ${item.barcode}` : ""}
                            </div>
                          </td>
                          <td className="py-3 pr-4 text-xs text-zinc-300">{item.category}</td>
                          <td className="py-3 pr-4">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-base font-bold text-zinc-50">
                                {formatQty(item.current_stock)}
                              </span>
                              <span className="text-xs text-zinc-400">{item.unit}</span>
                              {Number(item.current_stock) <= 0 ? (
                                <Badge variant="danger">Out</Badge>
                              ) : item.is_low_stock ? (
                                <Badge variant="warning">Low</Badge>
                              ) : (
                                <Badge variant="success">Healthy</Badge>
                              )}
                            </div>
                          </td>
                          <td className="py-3 pr-4 text-xs text-zinc-400">
                            {item.reorder_level} {item.unit}
                          </td>
                          <td className="py-3 text-right">
                            <div className="flex items-center justify-end gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="success-outline"
                                onClick={() => openStockInModal(item)}
                              >
                                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                Add Stock
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => openAdjustModal(item)}
                              >
                                <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                                Count
                              </Button>
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                disabled={!online}
                                aria-label={`Edit ${item.name}`}
                                title="Edit item details"
                                onClick={() => openEditModal(item)}
                              >
                                <Edit3 className="h-4 w-4" aria-hidden="true" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {activeTab === "ledger" && (
        <Card>
          <CardHeader>
            <CardTitle>Store Movement Ledger</CardTitle>
            <CardDescription>
              Full chronological history of stock additions, take-outs, and count adjustments.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {ledgerQuery.isError ? (
              <AlertBanner
                variant="error"
                action={
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void ledgerQuery.refetch()}
                  >
                    Retry
                  </Button>
                }
              >
                Unable to load store movement ledger.
              </AlertBanner>
            ) : ledgerQuery.isLoading ? (
              <div className="space-y-3" aria-label="Loading ledger">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <Skeleton key={idx} className="h-12 w-full" />
                ))}
              </div>
            ) : (ledgerQuery.data ?? []).length === 0 ? (
              <p className="py-10 text-center text-sm text-zinc-400">
                No stock transactions recorded yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-zinc-800 text-xs uppercase text-zinc-400">
                    <tr>
                      <th className="py-3 pr-4">Date</th>
                      <th className="py-3 pr-4">Type</th>
                      <th className="py-3 pr-4">Item</th>
                      <th className="py-3 pr-4">Balance Change</th>
                      <th className="py-3 pr-4">Recorded By</th>
                      <th className="py-3">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/80">
                    {(ledgerQuery.data ?? []).map((tx) => (
                      <tr key={tx.id} className="hover:bg-zinc-800/30">
                        <td className="whitespace-nowrap py-3 pr-4 text-xs text-zinc-400">
                          {formatDateTime(tx.created_at)}
                        </td>
                        <td className="py-3 pr-4">
                          <Badge
                            variant={
                              tx.transaction_type === "STOCK_IN"
                                ? "success"
                                : tx.transaction_type === "STOCK_OUT"
                                  ? "warning"
                                  : "info"
                            }
                          >
                            {formatTransactionType(tx.transaction_type)}
                          </Badge>
                        </td>
                        <td className="py-3 pr-4">
                          <div className="font-medium text-zinc-100">{tx.item_name}</div>
                          <div className="font-mono text-xs text-zinc-400">{tx.item_sku}</div>
                        </td>
                        <td className="whitespace-nowrap py-3 pr-4 font-mono text-xs">
                          <span className="text-zinc-400">{formatQty(tx.previous_stock)}</span>
                          {" → "}
                          <span className="font-bold text-zinc-100">
                            {formatQty(tx.remaining_stock)} {tx.item_unit}
                          </span>
                        </td>
                        <td className="py-3 pr-4 text-xs text-zinc-300">{tx.user_full_name}</td>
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

      {/* Create / Edit Item Modal (Miller's Law fieldsets + inline errors + category suggestions) */}
      <Modal
        open={itemModalOpen}
        onClose={() => {
          setItemModalOpen(false);
          setItemModalError(null);
        }}
        title={editingItem ? `Edit Item — ${editingItem.sku}` : "Register Catalog Item"}
        description="Stock quantities are updated separately via Add Stock or Count Adjustment."
      >
        <form onSubmit={(e) => void handleSaveItem(e)} className="space-y-5">
          {itemModalError && (
            <AlertBanner variant="error" onDismiss={() => setItemModalError(null)}>
              {itemModalError}
            </AlertBanner>
          )}

          <fieldset className="space-y-3">
            <legend className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Item Identity
            </legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="item-sku">SKU</Label>
                <Input
                  id="item-sku"
                  required
                  placeholder="MED-GLV-L"
                  value={sku}
                  onChange={(e) => {
                    setSku(e.target.value);
                    if (itemModalError) setItemModalError(null);
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="item-barcode">Barcode (optional)</Label>
                <Input
                  id="item-barcode"
                  placeholder="6001000000099"
                  value={barcode}
                  onChange={(e) => {
                    setBarcode(e.target.value);
                    if (itemModalError) setItemModalError(null);
                  }}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="item-name">Item Name</Label>
              <Input
                id="item-name"
                required
                placeholder="Nitrile Gloves (Large)"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (itemModalError) setItemModalError(null);
                }}
              />
            </div>
          </fieldset>

          <fieldset className="space-y-3 border-t border-zinc-800 pt-4">
            <legend className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Stock Policy
            </legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="item-category">Category</Label>
                <Input
                  id="item-category"
                  list="catalog-categories"
                  required
                  placeholder="Medical Supplies"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                />
                <datalist id="catalog-categories">
                  {categories.map((cat) => (
                    <option key={cat} value={cat} />
                  ))}
                </datalist>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="item-unit">Unit</Label>
                <Select id="item-unit" value={unit} onChange={(e) => setUnit(e.target.value)}>
                  <option value="pcs">pcs</option>
                  <option value="boxes">boxes</option>
                  <option value="kg">kg</option>
                  <option value="liters">liters</option>
                  <option value="packs">packs</option>
                  <option value="rolls">rolls</option>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="item-reorder">Reorder Level</Label>
                <Input
                  id="item-reorder"
                  type="number"
                  inputMode="numeric"
                  min="0"
                  step="1"
                  required
                  value={reorderLevel}
                  onChange={(e) => setReorderLevel(e.target.value)}
                />
              </div>
            </div>
          </fieldset>

          <div className="flex items-center justify-between gap-3 border-t border-zinc-800 pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setItemModalOpen(false);
                setItemModalError(null);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={savingItem} aria-busy={savingItem}>
              {savingItem ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Saving...
                </>
              ) : editingItem ? (
                "Save Changes"
              ) : (
                "Create Item"
              )}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Add Stock Modal */}
      <Modal
        open={stockInItem !== null}
        onClose={() => {
          setStockInItem(null);
          setStockInError(null);
        }}
        title={`Add Stock — ${stockInItem?.name ?? ""}`}
        description="Adds incoming supplies to store stock immediately (works offline and syncs automatically)."
      >
        {stockInItem && (
          <form onSubmit={(e) => void handleStockInSubmit(e)} className="space-y-4">
            {stockInError && (
              <AlertBanner variant="error" onDismiss={() => setStockInError(null)}>
                {stockInError}
              </AlertBanner>
            )}

            <div className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-950 p-4">
              <div>
                <p className="text-xs text-zinc-400">Current Stock</p>
                <p className="font-mono text-lg font-bold text-zinc-200">
                  {formatQty(stockInItem.current_stock)} {stockInItem.unit}
                </p>
              </div>
              <div className="text-right">
                <p className="text-xs text-emerald-400">After Intake</p>
                <p className="font-mono text-lg font-bold text-emerald-300">
                  {formatQty(stockInPreviewNew)} {stockInItem.unit}
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="stock-in-qty">Quantity to Add ({stockInItem.unit})</Label>
              <Input
                id="stock-in-qty"
                type="number"
                inputMode="decimal"
                min="0.001"
                step="any"
                required
                value={stockInQty}
                onChange={(e) => {
                  setStockInQty(e.target.value);
                  if (stockInError) setStockInError(null);
                }}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="stock-source">Stock Source</Label>
              <Select
                id="stock-source"
                value={stockSource}
                onChange={(e) => setStockSource(e.target.value as "purchased" | "donated")}
              >
                <option value="purchased">Purchased</option>
                <option value="donated">Donated</option>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="stock-in-notes">Reference / Delivery Note (optional)</Label>
              <Input
                id="stock-in-notes"
                placeholder="e.g. Supplier invoice #INV-402"
                value={stockInNotes}
                onChange={(e) => setStockInNotes(e.target.value)}
              />
            </div>

            <div className="flex items-center justify-between gap-3 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setStockInItem(null);
                  setStockInError(null);
                }}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={submittingTx} aria-busy={submittingTx}>
                {submittingTx ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Recording...
                  </>
                ) : online ? (
                  "Record Stock In"
                ) : (
                  "Queue Offline"
                )}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Verified Stock Count Modal */}
      <Modal
        open={adjustItem !== null}
        onClose={() => {
          setAdjustItem(null);
          setAdjustError(null);
        }}
        title={`Verified Stock Count — ${adjustItem?.name ?? ""}`}
        description="Reconcile your physical shelf count against system stock with an audited adjustment entry."
      >
        {adjustItem && (
          <form onSubmit={(e) => void handleAdjustmentSubmit(e)} className="space-y-4">
            {adjustError && (
              <AlertBanner variant="error" onDismiss={() => setAdjustError(null)}>
                {adjustError}
              </AlertBanner>
            )}

            <div className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-950 p-4">
              <div>
                <p className="text-xs text-zinc-400">System Balance</p>
                <p className="font-mono text-lg font-bold text-zinc-200">
                  {formatQty(adjustItem.current_stock)} {adjustItem.unit}
                </p>
              </div>
              <div className="text-right">
                <p className="text-xs text-sky-400">Variance</p>
                <p className="font-mono text-lg font-bold text-sky-300">
                  {adjustDelta > 0 ? `+${formatQty(adjustDelta)}` : formatQty(adjustDelta)}{" "}
                  {adjustItem.unit}
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="counted-stock">Verified Physical Count ({adjustItem.unit})</Label>
              <Input
                id="counted-stock"
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                required
                value={countedStock}
                onChange={(e) => {
                  setCountedStock(e.target.value);
                  if (adjustError) setAdjustError(null);
                }}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="adjust-notes">Reason / Audit Note</Label>
              <Input
                id="adjust-notes"
                required
                placeholder="e.g. Monthly shelf recount — 2 damaged boxes removed"
                value={adjustNotes}
                onChange={(e) => {
                  setAdjustNotes(e.target.value);
                  if (adjustError) setAdjustError(null);
                }}
              />
            </div>

            <div className="flex items-center justify-between gap-3 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setAdjustItem(null);
                  setAdjustError(null);
                }}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={submittingTx} aria-busy={submittingTx}>
                {submittingTx ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Saving...
                  </>
                ) : (
                  "Post Count Adjustment"
                )}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      <BarcodeScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={handleBarcodeDetected}
      />
    </div>
  );
}
