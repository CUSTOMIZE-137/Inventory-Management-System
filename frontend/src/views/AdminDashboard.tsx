import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Eye,
  KeyRound,
  Loader2,
  Package,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import { authHeaders, formatNetworkError, parseErrorDetail } from "../auth";
import type {
  AuditSummaryRead,
  ItemRead,
  TransactionRead,
  TransactionType,
  UserRead,
  UserRole,
} from "../api/types";
import { formatDateTime, formatQty, formatRole, formatTransactionType } from "../lib/utils";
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
  Input,
  Label,
  Modal,
  Select,
  Skeleton,
} from "../components/ui/primitives";

async function apiGet<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: authHeaders() });
  if (!response.ok) throw new Error(await parseErrorDetail(response));
  return (await response.json()) as T;
}

interface AdminDashboardProps {
  currentUser: UserRead;
  homeNonce?: number;
}

type AdminTab = "users" | "catalog" | "low-stock" | "audit";

/**
 * System Administrator console for user lifecycle governance (provision, role assignment,
 * password resets, activation/deactivation, deletion) and read-only oversight of catalog
 * items, low-stock alerts, and the immutable global ledger.
 */
export function AdminDashboard({ currentUser, homeNonce = 0 }: AdminDashboardProps) {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<AdminTab>("users");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Add User modal
  const [addUserOpen, setAddUserOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<UserRole>("REQUESTOR");
  const [creating, setCreating] = useState(false);
  const [addUserError, setAddUserError] = useState<string | null>(null);

  // Reset Password modal
  const [resetTarget, setResetTarget] = useState<UserRead | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetError, setResetError] = useState<string | null>(null);

  // Confirmation modals (Role change, Activate/Deactivate, Delete)
  const [pendingRoleChange, setPendingRoleChange] = useState<{
    user: UserRead;
    nextRole: UserRole;
  } | null>(null);
  const [pendingStatusChange, setPendingStatusChange] = useState<UserRead | null>(null);
  const [confirmActionError, setConfirmActionError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<UserRead | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  // Read-only Catalog Items filters
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogCategory, setCatalogCategory] = useState("ALL");
  const [catalogStatus, setCatalogStatus] = useState<"ALL" | "OUT" | "LOW" | "HEALTHY">("ALL");

  // Read-only Low-Stock Alerts filters
  const [lowStockSearch, setLowStockSearch] = useState("");
  const [lowStockCategory, setLowStockCategory] = useState("ALL");

  // Read-only Immutable Ledger filters
  const [auditSearch, setAuditSearch] = useState("");
  const [auditType, setAuditType] = useState<"ALL" | TransactionType>("ALL");

  useEffect(() => {
    if (homeNonce > 0) setActiveTab("users");
  }, [homeNonce]);

  const summaryQuery = useQuery({
    queryKey: ["admin-summary"],
    queryFn: () => apiGet<AuditSummaryRead>("/api/v1/audit/summary?recent_limit=50"),
    retry: false,
  });

  const usersQuery = useQuery({
    queryKey: ["admin-users"],
    queryFn: () => apiGet<UserRead[]>("/api/v1/users?limit=200"),
    retry: false,
  });

  const itemsQuery = useQuery({
    queryKey: ["admin-items"],
    queryFn: () => apiGet<ItemRead[]>("/api/v1/items?limit=500"),
    retry: false,
  });

  const auditQuery = useQuery({
    queryKey: ["admin-transactions"],
    queryFn: () => apiGet<TransactionRead[]>("/api/v1/transactions?limit=250"),
    retry: false,
  });

  const refreshAll = async () => {
    setError(null);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["admin-summary"] }),
      queryClient.invalidateQueries({ queryKey: ["admin-users"] }),
      queryClient.invalidateQueries({ queryKey: ["admin-items"] }),
      queryClient.invalidateQueries({ queryKey: ["admin-transactions"] }),
    ]);
  };

  const handleCreateUser = async (event: FormEvent) => {
    event.preventDefault();
    setAddUserError(null);
    setNotice(null);
    setCreating(true);
    try {
      const response = await fetch("/api/v1/users", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          full_name: newName.trim(),
          email: newEmail.trim(),
          password: newPassword,
          role: newRole,
        }),
      });
      if (!response.ok) throw new Error(await parseErrorDetail(response));
      setNewName("");
      setNewEmail("");
      setNewPassword("");
      setNewRole("REQUESTOR");
      setAddUserOpen(false);
      setNotice("New user account provisioned successfully.");
      await refreshAll();
    } catch (err) {
      setAddUserError(formatNetworkError(err, "Unable to create user."));
    } finally {
      setCreating(false);
    }
  };

  const handlePatchUser = async (
    target: UserRead,
    patch: { role?: UserRole; is_active?: boolean; password?: string },
    onModalError?: (msg: string) => void
  ) => {
    setNotice(null);
    setBusyUserId(target.id);
    try {
      const response = await fetch(`/api/v1/users/${target.id}`, {
        method: "PATCH",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(patch),
      });
      if (!response.ok) throw new Error(await parseErrorDetail(response));
      if (patch.password) {
        setNotice(`Password reset for ${target.full_name}.`);
        setResetTarget(null);
        setResetPassword("");
        setResetError(null);
      } else if (patch.role) {
        setNotice(`Updated ${target.full_name}'s role to ${formatRole(patch.role)}.`);
        setPendingRoleChange(null);
        setConfirmActionError(null);
      } else if (typeof patch.is_active === "boolean") {
        setNotice(
          patch.is_active
            ? `Reactivated account for ${target.full_name}.`
            : `Deactivated account for ${target.full_name}.`
        );
        setPendingStatusChange(null);
        setConfirmActionError(null);
      }
      await refreshAll();
    } catch (err) {
      const message = formatNetworkError(err, "Unable to update user.");
      if (onModalError) onModalError(message);
      else setError(message);
    } finally {
      setBusyUserId(null);
    }
  };

  const handleDeleteUser = async (target: UserRead) => {
    setDeleteError(null);
    setNotice(null);
    setBusyUserId(target.id);
    try {
      const response = await fetch(`/api/v1/users/${target.id}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (!response.ok) throw new Error(await parseErrorDetail(response));
      setDeleteTarget(null);
      setNotice(`Deleted user account ${target.full_name} (${target.email}).`);
      await refreshAll();
    } catch (err) {
      setDeleteError(formatNetworkError(err, "Unable to delete user."));
    } finally {
      setBusyUserId(null);
    }
  };

  const items = itemsQuery.data ?? [];
  const categories = useMemo(
    () => Array.from(new Set(items.map((item) => item.category))).sort(),
    [items]
  );

  const lowStockItems = useMemo(() => {
    return items
      .filter((item) => item.is_low_stock)
      .sort((a, b) => {
        const aOut = Number(a.current_stock) <= 0 ? 0 : 1;
        const bOut = Number(b.current_stock) <= 0 ? 0 : 1;
        if (aOut !== bOut) return aOut - bOut;
        const aDeficit = a.reorder_level - Number(a.current_stock);
        const bDeficit = b.reorder_level - Number(b.current_stock);
        if (aDeficit !== bDeficit) return bDeficit - aDeficit;
        return a.name.localeCompare(b.name);
      });
  }, [items]);

  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return items.filter((item) => {
      if (catalogCategory !== "ALL" && item.category !== catalogCategory) return false;
      const stock = Number(item.current_stock);
      if (catalogStatus === "OUT" && stock > 0) return false;
      if (catalogStatus === "LOW" && !(item.is_low_stock && stock > 0)) return false;
      if (catalogStatus === "HEALTHY" && item.is_low_stock) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        (item.barcode?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [items, catalogSearch, catalogCategory, catalogStatus]);

  const filteredLowStock = useMemo(() => {
    const q = lowStockSearch.trim().toLowerCase();
    return lowStockItems.filter((item) => {
      if (lowStockCategory !== "ALL" && item.category !== lowStockCategory) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        (item.barcode?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [lowStockItems, lowStockSearch, lowStockCategory]);

  const filteredAudit = useMemo(() => {
    const rows = auditQuery.data ?? [];
    const q = auditSearch.trim().toLowerCase();
    return rows.filter((tx) => {
      if (auditType !== "ALL" && tx.transaction_type !== auditType) return false;
      if (!q) return true;
      return (
        tx.item_name.toLowerCase().includes(q) ||
        tx.item_sku.toLowerCase().includes(q) ||
        tx.user_full_name.toLowerCase().includes(q) ||
        tx.user_email.toLowerCase().includes(q) ||
        (tx.notes?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [auditQuery.data, auditSearch, auditType]);

  const summary = summaryQuery.data;
  const isRefreshing =
    summaryQuery.isFetching ||
    usersQuery.isFetching ||
    itemsQuery.isFetching ||
    auditQuery.isFetching;

  const hasCatalogFilters =
    catalogSearch.trim().length > 0 || catalogCategory !== "ALL" || catalogStatus !== "ALL";
  const hasLowStockFilters = lowStockSearch.trim().length > 0 || lowStockCategory !== "ALL";
  const hasAuditFilters = auditSearch.trim().length > 0 || auditType !== "ALL";

  const activeQueryError =
    (summaryQuery.isError && summaryQuery.error) ||
    (activeTab === "users" && usersQuery.isError && usersQuery.error) ||
    ((activeTab === "catalog" || activeTab === "low-stock") &&
      itemsQuery.isError &&
      itemsQuery.error) ||
    (activeTab === "audit" && auditQuery.isError && auditQuery.error) ||
    null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-purple-300">
            System Governance &amp; Oversight
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-zinc-50">
            Administration Console
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Manage user accounts and monitor catalog inventory, low-stock alerts, and the audited
            ledger (read-only).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => void refreshAll()}
            disabled={isRefreshing}
          >
            <RefreshCw
              className={`h-4 w-4 ${isRefreshing ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh
          </Button>
          <Button
            type="button"
            onClick={() => {
              setAddUserError(null);
              setAddUserOpen(true);
            }}
          >
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            Add User
          </Button>
        </div>
      </div>

      {notice && (
        <AlertBanner variant="success" onDismiss={() => setNotice(null)}>
          {notice}
        </AlertBanner>
      )}
      {error && (
        <AlertBanner variant="error" onDismiss={() => setError(null)}>
          {error}
        </AlertBanner>
      )}
      {activeQueryError && (
        <AlertBanner
          variant="error"
          action={
            <Button type="button" size="sm" variant="outline" onClick={() => void refreshAll()}>
              Retry
            </Button>
          }
        >
          Unable to load data:{" "}
          {activeQueryError instanceof Error ? activeQueryError.message : "Network error."}
        </AlertBanner>
      )}

      {/* Unified KPI + Section Switcher (Hick's Law & Jakob's Law: single semantic tablist) */}
      <div
        role="tablist"
        aria-label="Administration sections"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "users"}
          onClick={() => setActiveTab("users")}
          className={`rounded-xl border p-5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer ${
            activeTab === "users"
              ? "border-purple-400 bg-purple-500/10 shadow-sm"
              : "border-zinc-800 bg-zinc-900/90 hover:border-zinc-700 hover:bg-zinc-800/60"
          }`}
        >
          <div className="flex items-center justify-between text-xs font-medium text-zinc-300">
            <span>User Management</span>
            <Users className="h-4 w-4 text-purple-400" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-zinc-50">
            {summary ? `${summary.active_users} / ${summary.total_users}` : "—"}
          </p>
          <p className="mt-1 text-xs text-zinc-400">
            {summary
              ? `${summary.users_by_role.ADMIN ?? 0} admin · ${summary.users_by_role.STORE_MANAGER ?? 0} manager · ${summary.users_by_role.REQUESTOR ?? 0} requestor`
              : "Loading summary..."}
          </p>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "catalog"}
          onClick={() => setActiveTab("catalog")}
          className={`rounded-xl border p-5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer ${
            activeTab === "catalog"
              ? "border-amber-400 bg-amber-400/10 shadow-sm"
              : "border-zinc-800 bg-zinc-900/90 hover:border-zinc-700 hover:bg-zinc-800/60"
          }`}
        >
          <div className="flex items-center justify-between text-xs font-medium text-zinc-300">
            <span>Catalog Items</span>
            <Package className="h-4 w-4 text-amber-400" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-zinc-50">
            {summary ? summary.total_items : "—"}
          </p>
          <p className="mt-1 text-xs text-zinc-400">
            {summary
              ? `${formatQty(summary.total_stock_units)} total units on hand`
              : "Loading summary..."}
          </p>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "low-stock"}
          onClick={() => setActiveTab("low-stock")}
          className={`rounded-xl border p-5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer ${
            activeTab === "low-stock"
              ? "border-amber-400 bg-amber-400/10 shadow-sm"
              : "border-zinc-800 bg-zinc-900/90 hover:border-zinc-700 hover:bg-zinc-800/60"
          }`}
        >
          <div className="flex items-center justify-between text-xs font-medium text-zinc-300">
            <span>Low-Stock Alerts</span>
            <AlertTriangle className="h-4 w-4 text-amber-400" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-amber-300">
            {summary ? summary.low_stock_items : "—"}
          </p>
          <p className="mt-1 text-xs text-zinc-400">Items at or below reorder threshold</p>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "audit"}
          onClick={() => setActiveTab("audit")}
          className={`rounded-xl border p-5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 cursor-pointer ${
            activeTab === "audit"
              ? "border-sky-400 bg-sky-500/10 shadow-sm"
              : "border-zinc-800 bg-zinc-900/90 hover:border-zinc-700 hover:bg-zinc-800/60"
          }`}
        >
          <div className="flex items-center justify-between text-xs font-medium text-zinc-300">
            <span>Immutable Ledger</span>
            <Activity className="h-4 w-4 text-sky-400" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-zinc-50">
            {summary ? summary.total_transactions : "—"}
          </p>
          <p className="mt-1 text-xs text-zinc-400">Complete audited stock history</p>
        </button>
      </div>

      {activeTab === "users" && (
        <Card>
          <CardHeader>
            <CardTitle>System Users &amp; Roles</CardTitle>
            <CardDescription>
              Assign roles, reset credentials, activate/deactivate, or delete unused accounts.
              Accounts with recorded ledger transactions can be deactivated to preserve audit
              integrity.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {usersQuery.isLoading ? (
              <div className="space-y-3" aria-label="Loading users">
                {Array.from({ length: 5 }).map((_, idx) => (
                  <Skeleton key={idx} className="h-14 w-full" />
                ))}
              </div>
            ) : (usersQuery.data ?? []).length === 0 ? (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <p className="text-sm text-zinc-400">No user accounts found.</p>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setAddUserError(null);
                    setAddUserOpen(true);
                  }}
                >
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                  Add User
                </Button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-zinc-800 text-xs uppercase text-zinc-400">
                    <tr>
                      <th className="py-3 pr-4">User</th>
                      <th className="py-3 pr-4">Role</th>
                      <th className="py-3 pr-4">Status</th>
                      <th className="py-3 pr-4">Created</th>
                      <th className="py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/80">
                    {(usersQuery.data ?? []).map((u) => {
                      const isSelf = u.id === currentUser.id;
                      const busy = busyUserId === u.id;
                      return (
                        <tr key={u.id} className="hover:bg-zinc-800/30">
                          <td className="py-3 pr-4">
                            <div className="font-medium text-zinc-100">
                              {u.full_name}{" "}
                              {isSelf && (
                                <span className="ml-1 text-xs text-amber-400">(You)</span>
                              )}
                            </div>
                            <div className="text-xs text-zinc-400">{u.email}</div>
                          </td>
                          <td className="py-3 pr-4">
                            <Select
                              aria-label={`Role for ${u.full_name}`}
                              className="min-h-9 w-44 text-xs"
                              value={u.role}
                              disabled={isSelf || busy}
                              onChange={(e) => {
                                const nextRole = e.target.value as UserRole;
                                if (nextRole !== u.role) {
                                  setConfirmActionError(null);
                                  setPendingRoleChange({ user: u, nextRole });
                                }
                              }}
                            >
                              <option value="ADMIN">System Admin (Oversight)</option>
                              <option value="STORE_MANAGER">Store Manager</option>
                              <option value="REQUESTOR">Requestor</option>
                            </Select>
                          </td>
                          <td className="py-3 pr-4">
                            <Badge variant={u.is_active ? "success" : "danger"}>
                              {u.is_active ? "Active" : "Inactive"}
                            </Badge>
                          </td>
                          <td className="whitespace-nowrap py-3 pr-4 text-xs text-zinc-400">
                            {formatDateTime(u.created_at)}
                          </td>
                          <td className="py-3 text-right">
                            <div className="flex items-center justify-end gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() => {
                                  setResetTarget(u);
                                  setResetPassword("");
                                  setResetError(null);
                                }}
                              >
                                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                                Reset Password
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant={u.is_active ? "ghost" : "success-outline"}
                                disabled={isSelf || busy}
                                onClick={() => {
                                  setConfirmActionError(null);
                                  setPendingStatusChange(u);
                                }}
                              >
                                {u.is_active ? "Deactivate" : "Activate"}
                              </Button>
                              <span
                                aria-hidden="true"
                                className="mx-1 h-5 w-px bg-zinc-800"
                              />
                              <Button
                                type="button"
                                size="sm"
                                variant="destructive-outline"
                                disabled={isSelf || busy}
                                title={
                                  isSelf
                                    ? "You cannot delete your own account"
                                    : `Delete ${u.full_name}`
                                }
                                onClick={() => {
                                  setDeleteError(null);
                                  setDeleteTarget(u);
                                }}
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                Delete
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {activeTab === "catalog" && (
        <Card>
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <CardTitle>Catalog Items</CardTitle>
                <Badge variant="admin">
                  <Eye className="h-3 w-3" aria-hidden="true" />
                  Read-Only
                </Badge>
              </div>
              <CardDescription>
                Live store catalog oversight. Only Store Managers can add or edit items and adjust
                stock levels.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
                  aria-hidden="true"
                />
                <Input
                  aria-label="Search catalog items"
                  className="w-56 pl-9 text-xs"
                  placeholder="Search SKU, name, barcode..."
                  value={catalogSearch}
                  onChange={(e) => setCatalogSearch(e.target.value)}
                />
              </div>
              <Select
                aria-label="Filter catalog category"
                className="w-40 text-xs"
                value={catalogCategory}
                onChange={(e) => setCatalogCategory(e.target.value)}
              >
                <option value="ALL">All Categories</option>
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </Select>
              <Select
                aria-label="Filter catalog stock status"
                className="w-36 text-xs"
                value={catalogStatus}
                onChange={(e) =>
                  setCatalogStatus(e.target.value as "ALL" | "OUT" | "LOW" | "HEALTHY")
                }
              >
                <option value="ALL">All Statuses</option>
                <option value="OUT">Out of Stock</option>
                <option value="LOW">Low Stock</option>
                <option value="HEALTHY">Healthy</option>
              </Select>
            </div>
          </CardHeader>
          <CardContent>
            {itemsQuery.isLoading ? (
              <div className="space-y-3" aria-label="Loading catalog">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <Skeleton key={idx} className="h-12 w-full" />
                ))}
              </div>
            ) : filteredCatalog.length === 0 ? (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <p className="text-sm text-zinc-400">
                  No catalog items match your current filters.
                </p>
                {hasCatalogFilters && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setCatalogSearch("");
                      setCatalogCategory("ALL");
                      setCatalogStatus("ALL");
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Clear filters
                  </Button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-zinc-800 text-xs uppercase text-zinc-400">
                    <tr>
                      <th className="py-3 pr-4">Item / SKU</th>
                      <th className="py-3 pr-4">Category</th>
                      <th className="py-3 pr-4">Live Stock</th>
                      <th className="py-3 pr-4">Reorder Level</th>
                      <th className="py-3">Last Updated</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/80">
                    {filteredCatalog.map((item) => (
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
                        <td className="whitespace-nowrap py-3 text-xs text-zinc-400">
                          {formatDateTime(item.updated_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {activeTab === "low-stock" && (
        <Card>
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <CardTitle>Low-Stock Alerts</CardTitle>
                <Badge variant="admin">
                  <Eye className="h-3 w-3" aria-hidden="true" />
                  Read-Only
                </Badge>
              </div>
              <CardDescription>
                Items currently at or below their reorder threshold, ordered by urgency. Restocking
                is performed by Store Managers.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
                  aria-hidden="true"
                />
                <Input
                  aria-label="Search low-stock items"
                  className="w-56 pl-9 text-xs"
                  placeholder="Search low-stock items..."
                  value={lowStockSearch}
                  onChange={(e) => setLowStockSearch(e.target.value)}
                />
              </div>
              <Select
                aria-label="Filter low-stock category"
                className="w-40 text-xs"
                value={lowStockCategory}
                onChange={(e) => setLowStockCategory(e.target.value)}
              >
                <option value="ALL">All Categories</option>
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </Select>
            </div>
          </CardHeader>
          <CardContent>
            {itemsQuery.isLoading ? (
              <div className="space-y-3" aria-label="Loading low-stock alerts">
                {Array.from({ length: 5 }).map((_, idx) => (
                  <Skeleton key={idx} className="h-12 w-full" />
                ))}
              </div>
            ) : filteredLowStock.length === 0 ? (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <p className="text-sm text-zinc-400">
                  {lowStockItems.length === 0
                    ? "All catalog items are currently above their reorder threshold."
                    : "No low-stock alerts match your current filters."}
                </p>
                {hasLowStockFilters && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setLowStockSearch("");
                      setLowStockCategory("ALL");
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Clear filters
                  </Button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-zinc-800 text-xs uppercase text-zinc-400">
                    <tr>
                      <th className="py-3 pr-4">Item / SKU</th>
                      <th className="py-3 pr-4">Category</th>
                      <th className="py-3 pr-4">Current Stock</th>
                      <th className="py-3 pr-4">Reorder Threshold</th>
                      <th className="py-3 pr-4">Status</th>
                      <th className="py-3">Last Updated</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/80">
                    {filteredLowStock.map((item) => {
                      const stock = Number(item.current_stock);
                      const deficit = Math.max(0, item.reorder_level - stock);
                      return (
                        <tr key={item.id} className="hover:bg-zinc-800/30">
                          <td className="py-3 pr-4">
                            <div className="font-medium text-zinc-100">{item.name}</div>
                            <div className="font-mono text-xs text-zinc-400">
                              {item.sku}
                              {item.barcode ? ` · BC: ${item.barcode}` : ""}
                            </div>
                          </td>
                          <td className="py-3 pr-4 text-xs text-zinc-300">{item.category}</td>
                          <td className="py-3 pr-4 font-mono">
                            <span
                              className={`text-base font-bold ${stock <= 0 ? "text-red-300" : "text-amber-300"}`}
                            >
                              {formatQty(stock)}
                            </span>{" "}
                            <span className="text-xs text-zinc-400">{item.unit}</span>
                          </td>
                          <td className="py-3 pr-4 font-mono text-xs text-zinc-300">
                            {item.reorder_level} {item.unit}
                            {deficit > 0 && (
                              <span className="ml-1.5 text-zinc-400">
                                ({formatQty(deficit)} below)
                              </span>
                            )}
                          </td>
                          <td className="py-3 pr-4">
                            {stock <= 0 ? (
                              <Badge variant="danger">Out of Stock</Badge>
                            ) : (
                              <Badge variant="warning">Low Stock</Badge>
                            )}
                          </td>
                          <td className="whitespace-nowrap py-3 text-xs text-zinc-400">
                            {formatDateTime(item.updated_at)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {activeTab === "audit" && (
        <Card>
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <CardTitle>Immutable Ledger Events</CardTitle>
                <Badge variant="admin">
                  <Eye className="h-3 w-3" aria-hidden="true" />
                  Read-Only
                </Badge>
              </div>
              <CardDescription>
                Append-only audit ledger of all stock additions, take-outs, and count corrections.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
                  aria-hidden="true"
                />
                <Input
                  aria-label="Search audit transactions"
                  className="w-56 pl-9 text-xs"
                  placeholder="Search item, SKU, user..."
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                />
              </div>
              <Select
                aria-label="Filter transaction type"
                className="w-44 text-xs"
                value={auditType}
                onChange={(e) => setAuditType(e.target.value as "ALL" | TransactionType)}
              >
                <option value="ALL">All Types</option>
                <option value="STOCK_IN">Stock In</option>
                <option value="STOCK_OUT">Take-Out</option>
                <option value="ADJUSTMENT">Count Adjustment</option>
              </Select>
            </div>
          </CardHeader>
          <CardContent>
            {auditQuery.isLoading ? (
              <div className="space-y-3" aria-label="Loading audit ledger">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <Skeleton key={idx} className="h-12 w-full" />
                ))}
              </div>
            ) : filteredAudit.length === 0 ? (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <p className="text-sm text-zinc-400">
                  No audit transactions match your current filters.
                </p>
                {hasAuditFilters && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setAuditSearch("");
                      setAuditType("ALL");
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Clear filters
                  </Button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-zinc-800 text-xs uppercase text-zinc-400">
                    <tr>
                      <th className="py-3 pr-4">Timestamp</th>
                      <th className="py-3 pr-4">Actor</th>
                      <th className="py-3 pr-4">Type</th>
                      <th className="py-3 pr-4">Item</th>
                      <th className="py-3 pr-4">Balance Snapshot</th>
                      <th className="py-3">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/80">
                    {filteredAudit.map((tx) => (
                      <tr key={tx.id} className="hover:bg-zinc-800/30">
                        <td className="whitespace-nowrap py-3 pr-4 text-xs text-zinc-400">
                          {formatDateTime(tx.created_at)}
                        </td>
                        <td className="py-3 pr-4">
                          <div className="font-medium text-zinc-100">{tx.user_full_name}</div>
                          <div className="text-xs text-zinc-400">{formatRole(tx.user_role)}</div>
                        </td>
                        <td className="py-3 pr-4">
                          <div className="flex flex-wrap items-center gap-1.5">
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
                            {tx.stock_source && (
                              <Badge variant="default" className="capitalize">
                                {tx.stock_source}
                              </Badge>
                            )}
                          </div>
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
                          <span className="ml-1.5 text-zinc-400">
                            (
                            {tx.transaction_type === "STOCK_IN"
                              ? "+"
                              : tx.transaction_type === "STOCK_OUT"
                                ? "-"
                                : "±"}
                            {formatQty(tx.quantity)})
                          </span>
                        </td>
                        <td className="py-3 text-xs text-zinc-300">{tx.notes || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Add User Modal */}
      <Modal
        open={addUserOpen}
        onClose={() => {
          setAddUserOpen(false);
          setAddUserError(null);
        }}
        title="Provision New User"
        description="Assign an exact system role. Users can sign in immediately."
      >
        <form onSubmit={(e) => void handleCreateUser(e)} className="space-y-4">
          {addUserError && (
            <AlertBanner variant="error" onDismiss={() => setAddUserError(null)}>
              {addUserError}
            </AlertBanner>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="new-user-name">Full Name</Label>
            <Input
              id="new-user-name"
              autoComplete="name"
              required
              placeholder="Jane Doe"
              value={newName}
              onChange={(e) => {
                setNewName(e.target.value);
                if (addUserError) setAddUserError(null);
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-user-email">Email Address</Label>
            <Input
              id="new-user-email"
              type="email"
              autoComplete="email"
              inputMode="email"
              required
              placeholder="jane@organization.org"
              value={newEmail}
              onChange={(e) => {
                setNewEmail(e.target.value);
                if (addUserError) setAddUserError(null);
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-user-password">Password (min 8 characters)</Label>
            <Input
              id="new-user-password"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              placeholder="Temporary password"
              value={newPassword}
              onChange={(e) => {
                setNewPassword(e.target.value);
                if (addUserError) setAddUserError(null);
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-user-role">Role</Label>
            <Select
              id="new-user-role"
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as UserRole)}
            >
              <option value="REQUESTOR">Requestor — Stock Lookup &amp; Take-Out</option>
              <option value="STORE_MANAGER">Store Manager — Catalog &amp; Stock Intake</option>
              <option value="ADMIN">System Admin — Governance &amp; Users</option>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-3 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setAddUserOpen(false);
                setAddUserError(null);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={creating} aria-busy={creating}>
              {creating ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Creating...
                </>
              ) : (
                "Create User"
              )}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Reset Password Modal */}
      <Modal
        open={resetTarget !== null}
        onClose={() => {
          setResetTarget(null);
          setResetError(null);
        }}
        title={`Reset Password — ${resetTarget?.full_name ?? ""}`}
        description="Set a new password (minimum 8 characters) for this user account."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (resetTarget) {
              void handlePatchUser(resetTarget, { password: resetPassword }, setResetError);
            }
          }}
          className="space-y-4"
        >
          {resetError && (
            <AlertBanner variant="error" onDismiss={() => setResetError(null)}>
              {resetError}
            </AlertBanner>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="reset-password-input">New Password</Label>
            <Input
              id="reset-password-input"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              placeholder="Enter new password"
              value={resetPassword}
              onChange={(e) => {
                setResetPassword(e.target.value);
                if (resetError) setResetError(null);
              }}
            />
          </div>
          <div className="flex items-center justify-between gap-3 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setResetTarget(null);
                setResetError(null);
              }}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!resetTarget || busyUserId === resetTarget.id}
              aria-busy={Boolean(resetTarget && busyUserId === resetTarget.id)}
            >
              {resetTarget && busyUserId === resetTarget.id ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Updating...
                </>
              ) : (
                "Update Password"
              )}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Confirm Role Change Modal (prevents accidental privilege escalation) */}
      <ConfirmModal
        open={pendingRoleChange !== null}
        onClose={() => {
          setPendingRoleChange(null);
          setConfirmActionError(null);
        }}
        onConfirm={() => {
          if (pendingRoleChange) {
            return handlePatchUser(
              pendingRoleChange.user,
              { role: pendingRoleChange.nextRole },
              setConfirmActionError
            );
          }
        }}
        title="Confirm Role Change"
        description="Changing a user's role updates their permissions immediately."
        confirmLabel="Confirm Role Change"
        confirmVariant="default"
        busy={Boolean(pendingRoleChange && busyUserId === pendingRoleChange.user.id)}
        error={confirmActionError}
      >
        {pendingRoleChange && (
          <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 text-sm text-zinc-200">
            <p className="font-semibold text-zinc-50">{pendingRoleChange.user.full_name}</p>
            <p className="text-xs text-zinc-400">{pendingRoleChange.user.email}</p>
            <p className="mt-3 text-xs text-zinc-300">
              {formatRole(pendingRoleChange.user.role)} →{" "}
              <strong className="text-amber-300">
                {formatRole(pendingRoleChange.nextRole)}
              </strong>
            </p>
          </div>
        )}
      </ConfirmModal>

      {/* Confirm Activate / Deactivate Modal */}
      <ConfirmModal
        open={pendingStatusChange !== null}
        onClose={() => {
          setPendingStatusChange(null);
          setConfirmActionError(null);
        }}
        onConfirm={() => {
          if (pendingStatusChange) {
            return handlePatchUser(
              pendingStatusChange,
              { is_active: !pendingStatusChange.is_active },
              setConfirmActionError
            );
          }
        }}
        title={pendingStatusChange?.is_active ? "Deactivate User Account?" : "Reactivate User Account?"}
        description={
          pendingStatusChange?.is_active
            ? "Deactivated users can no longer sign in, while their historical ledger entries remain intact."
            : "This user will regain access with their assigned role immediately."
        }
        confirmLabel={pendingStatusChange?.is_active ? "Deactivate Account" : "Activate Account"}
        confirmVariant={pendingStatusChange?.is_active ? "destructive" : "success"}
        busy={Boolean(pendingStatusChange && busyUserId === pendingStatusChange.id)}
        error={confirmActionError}
      >
        {pendingStatusChange && (
          <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 text-sm text-zinc-200">
            <p className="font-semibold text-zinc-50">{pendingStatusChange.full_name}</p>
            <p className="text-xs text-zinc-400">{pendingStatusChange.email}</p>
            <p className="mt-2 text-xs text-zinc-400">
              Role: <span className="font-semibold text-zinc-200">{formatRole(pendingStatusChange.role)}</span>
            </p>
          </div>
        )}
      </ConfirmModal>

      {/* Delete User Confirmation Modal */}
      <Modal
        open={deleteTarget !== null}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        title="Delete User Account"
        description="This permanently removes the user from the system and cannot be undone."
      >
        {deleteTarget && (
          <div className="space-y-4">
            {deleteError && (
              <AlertBanner variant="error" onDismiss={() => setDeleteError(null)}>
                {deleteError}
              </AlertBanner>
            )}
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-zinc-200">
              <p className="font-semibold text-zinc-50">{deleteTarget.full_name}</p>
              <p className="text-xs text-zinc-300">{deleteTarget.email}</p>
              <p className="mt-2 text-xs text-zinc-400">
                Role:{" "}
                <span className="font-semibold text-zinc-200">{formatRole(deleteTarget.role)}</span>
              </p>
            </div>
            <p className="text-xs text-zinc-400">
              Note: If this user has recorded stock ledger transactions, deletion will be blocked to
              preserve the immutable audit trail — use <strong>Deactivate</strong> instead.
            </p>
            <div className="flex items-center justify-between gap-4 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteError(null);
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={busyUserId === deleteTarget.id}
                aria-busy={busyUserId === deleteTarget.id}
                onClick={() => void handleDeleteUser(deleteTarget)}
              >
                {busyUserId === deleteTarget.id ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Deleting...
                  </>
                ) : (
                  <>
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                    Delete User
                  </>
                )}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
