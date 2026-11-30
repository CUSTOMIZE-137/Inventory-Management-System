import { useState } from "react";
import { AlertTriangle, CheckCircle2, RefreshCw, RotateCcw, Trash2, WifiOff } from "lucide-react";
import type { QueuedTransaction } from "../db";
import { formatDateTime, formatQty, formatTransactionType } from "../lib/utils";
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmModal,
} from "./ui/primitives";

interface SyncQueuePanelProps {
  queue: QueuedTransaction[];
  online: boolean;
  syncing: boolean;
  onSyncNow: () => void;
  onDiscard: (key: string) => void | Promise<void>;
  onRestore?: (entry: QueuedTransaction) => void | Promise<void>;
  onClearRejected: () => void | Promise<void>;
}

export function SyncQueuePanel({
  queue,
  online,
  syncing,
  onSyncNow,
  onDiscard,
  onRestore,
  onClearRejected,
}: SyncQueuePanelProps) {
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [lastDiscarded, setLastDiscarded] = useState<QueuedTransaction | null>(null);
  const [restoring, setRestoring] = useState(false);

  const rejectedCount = queue.filter((q) => Boolean(q.error)).length;

  const handleDiscardWithUndo = async (entry: QueuedTransaction) => {
    setLastDiscarded(entry);
    await onDiscard(entry.idempotency_key);
  };

  const handleUndoDiscard = async () => {
    if (!lastDiscarded || !onRestore) return;
    setRestoring(true);
    try {
      await onRestore(lastDiscarded);
      setLastDiscarded(null);
    } finally {
      setRestoring(false);
    }
  };

  const handleConfirmClearRejected = async () => {
    setClearing(true);
    try {
      await onClearRejected();
      setConfirmClearOpen(false);
    } finally {
      setClearing(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle>Offline Sync Queue</CardTitle>
          <CardDescription>
            Stock entries saved on this device while offline. They upload automatically when
            connected.
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          {rejectedCount > 0 && (
            <Button
              type="button"
              size="sm"
              variant="destructive-outline"
              onClick={() => setConfirmClearOpen(true)}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Clear Failed ({rejectedCount})
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            disabled={!online || syncing || queue.length === 0}
            aria-busy={syncing}
            onClick={onSyncNow}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} aria-hidden="true" />
            {syncing ? "Syncing..." : "Sync Now"}
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {!online && (
          <div
            role="status"
            className="flex items-center gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-200"
          >
            <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              You are offline. Saved entries are safely stored on this device and will upload once
              you reconnect.
            </span>
          </div>
        )}

        {lastDiscarded && onRestore && (
          <AlertBanner
            variant="info"
            onDismiss={() => setLastDiscarded(null)}
            action={
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={restoring}
                onClick={() => void handleUndoDiscard()}
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Undo
              </Button>
            }
          >
            Removed queued {formatTransactionType(lastDiscarded.transaction_type).toLowerCase()} for{" "}
            <strong className="font-semibold text-zinc-50">{lastDiscarded.item_name}</strong>.
          </AlertBanner>
        )}

        {queue.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 py-10 text-center">
            <CheckCircle2 className="h-8 w-8 text-emerald-400" aria-hidden="true" />
            <p className="mt-2 font-medium text-zinc-200">All transactions synced</p>
            <p className="mt-1 text-xs text-zinc-400">
              No pending stock additions, take-outs, or count adjustments on this device.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-zinc-800">
            {queue.map((entry) => (
              <div
                key={entry.idempotency_key}
                className="flex flex-col gap-3 py-4 first:pt-1 last:pb-1 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-zinc-100">{entry.item_name}</span>
                    <span className="font-mono text-xs text-zinc-400">{entry.item_sku}</span>
                    <Badge
                      variant={
                        entry.transaction_type === "STOCK_IN"
                          ? "success"
                          : entry.transaction_type === "STOCK_OUT"
                            ? "warning"
                            : "info"
                      }
                    >
                      {formatTransactionType(entry.transaction_type)}
                    </Badge>
                  </div>
                  <p className="text-xs text-zinc-400">
                    {entry.transaction_type === "ADJUSTMENT"
                      ? `Verified count: ${formatQty(entry.counted_stock ?? 0)} ${entry.item_unit}`
                      : `Qty: ${entry.transaction_type === "STOCK_IN" ? "+" : "-"}${formatQty(entry.quantity ?? 0)} ${entry.item_unit}`}
                    {" · "}
                    Preview: {formatQty(entry.previous_stock_preview)} →{" "}
                    <strong className="text-zinc-200">
                      {formatQty(entry.remaining_stock_preview)} {entry.item_unit}
                    </strong>
                    {" · "}
                    Queued {formatDateTime(new Date(entry.created_at).toISOString())}
                  </p>
                  {entry.notes && <p className="text-xs text-zinc-400">Note: {entry.notes}</p>}
                  {entry.error && (
                    <p role="alert" className="flex items-center gap-1.5 text-xs text-red-300">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      {entry.error}
                    </p>
                  )}
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant="destructive-outline"
                  onClick={() => void handleDiscardWithUndo(entry)}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Discard
                </Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>

      <ConfirmModal
        open={confirmClearOpen}
        onClose={() => setConfirmClearOpen(false)}
        onConfirm={handleConfirmClearRejected}
        title={`Clear ${rejectedCount} failed ${rejectedCount === 1 ? "entry" : "entries"}?`}
        description="These failed offline stock entries will be permanently removed from this device and will not be synced."
        confirmLabel={`Clear Failed (${rejectedCount})`}
        confirmVariant="destructive"
        busy={clearing}
      />
    </Card>
  );
}
