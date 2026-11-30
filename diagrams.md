## 1. Deployment Diagram

The codebase supports **three production deployment topologies**: containerized multi-service **Docker Compose** ([docker-compose.yml](file:///E:/AnsB256/Inventory-Management-System/docker-compose.yml)), **Vercel Full-Stack + Neon Postgres** ([vercel.json](file:///E:/AnsB256/Inventory-Management-System/vercel.json)), and single-host **AWS EC2 with Caddy** ([Caddyfile](file:///E:/AnsB256/Inventory-Management-System/Caddyfile)).

### 1A. Primary Production Deployment (Client PWA & Docker Compose Stack)

![diagram](./diagrams-1.svg)

### 1B. Cloud & Alternative Production Topologies (Vercel + Neon & AWS EC2 + Caddy)

![diagram](./diagrams-2.svg)

> [!NOTE]
> **Environment-Adaptive Database Engine Tuning** ([db.py](file:///E:/AnsB256/Inventory-Management-System/backend/app/db.py#L31-L65)):
> - **Long-lived servers (Docker / EC2)**: `QueuePool` (`pool_size=5`, `max_overflow=10`, `pool_pre_ping=True`) over `asyncpg`.
> - **Serverless (Vercel `VERCEL=1` / Neon `-pooler.`)**: `NullPool` + `statement_cache_size=0` to avoid frozen-socket leaks and PgBouncer `DuplicatePreparedStatementError`.
> - **Local Development / Testing (SQLite)**: `aiosqlite` with `PRAGMA foreign_keys=ON`, `PRAGMA busy_timeout=5000`, and in-process `_sqlite_item_locks` serialization.

---

## 2. Class Diagram

The class design is separated into **Backend Domain, Services & Schemas** and **Frontend PWA, Offline Storage & UI Components** to preserve readability while capturing all classes, attributes, methods, and relationships.

### 2A. Backend Domain Models, Services, Security & API Schemas

![diagram](./diagrams-3.svg)

### 2B. Frontend PWA Client, Offline Storage & Component Architecture

![diagram](./diagrams-4.svg)

---

## 3. Use Case Diagram

All system capabilities are strictly partitioned across **three application RBAC roles** (`ADMIN`, `STORE_MANAGER`, `REQUESTOR`), an **Operations CLI Actor** (`System Operator`), and the **Service Worker / Background Sync** secondary actor.

![diagram](./diagrams-5.svg)

### RBAC & Use Case Verification Matrix

| Role / Actor | Permitted Endpoints | Enforced Restrictions & Business Rules |
|---|---|---|
| **`ADMIN`** | `/api/v1/users*`, `/api/v1/audit/summary`, `GET /api/v1/items*`, `GET /api/v1/transactions` | Cannot deactivate, demote, or delete own account; cannot delete users with ledger entries (`409 Conflict`); cannot mutate items (`403`) or record any stock transactions (`403`). |
| **`STORE_MANAGER`** | `GET/POST/PATCH /api/v1/items*`, `POST /api/v1/transactions*` (`STOCK_IN`, `ADJUSTMENT`), `GET /api/v1/transactions` | Cannot manage users (`403`) or view `/audit/summary` (`403`); cannot log `STOCK_OUT` (`403`); new items initialize at `0` stock and must receive stock via `STOCK_IN`. |
| **`REQUESTOR`** | `GET /api/v1/items*`, `POST /api/v1/transactions*` (`STOCK_OUT`), `GET /api/v1/transactions` (self-scoped) | Read-only catalog; cannot log `STOCK_IN` or `ADJUSTMENT` (`403`); `STOCK_OUT` rejected with `400` if `quantity > current_stock`; ledger query strictly filtered to `user_id == current_user.id`. |
| **System Operator** | CLI (`app.cli`), Alembic, `GET /health`, `GET /ready` | Bootstraps initial `ADMIN` superuser (no demo accounts shipped); executes DDL migrations via unpooled sync DB URL. |

---

## 4. Entity-Relationship Diagram (ERD)

The system employs a **dual-tier data model**: a normalized, constraint-hardened **3-table relational database** on the server ([models.py](file:///E:/AnsB256/Inventory-Management-System/backend/app/models.py)) and a mirrored **3-store IndexedDB schema** (`InventoryPWA_v2`) in the browser ([db.ts](file:///E:/AnsB256/Inventory-Management-System/frontend/src/db.ts)).

### 4A. Server-Side Relational Database ERD (PostgreSQL 16 / SQLite)

![diagram](./diagrams-6.svg)

### 4B. Client-Side Offline IndexedDB ERD (`InventoryPWA_v2` via Dexie.js)

![diagram](./diagrams-7.svg)

### Database Integrity Constraints & Composite Indexes

| Table | Constraint / Index Name | Definition & Purpose |
|---|---|---|
| `items` | `ck_items_current_stock_nonnegative` | `CHECK (current_stock >= 0)` — database-level last-resort guard against negative stock. |
| `items` | `ck_items_reorder_level_nonnegative` | `CHECK (reorder_level >= 0)` — prevents invalid negative reorder thresholds. |
| `stock_transactions` | `uq_stock_transactions_idempotency_key` | `UNIQUE (idempotency_key)` — guarantees idempotent offline replay with zero duplicate ledger mutations. |
| `stock_transactions` | `ck_stock_transactions_quantity_positive` | `CHECK (quantity > 0)` — ensures every recorded delta is strictly positive. |
| `stock_transactions` | `ck_stock_transactions_previous_stock_nonnegative` | `CHECK (previous_stock >= 0)` — validates non-negative pre-transaction snapshot. |
| `stock_transactions` | `ck_stock_transactions_remaining_stock_nonnegative` | `CHECK (remaining_stock >= 0)` — validates non-negative post-transaction snapshot. |
| `stock_transactions` | `ix_stock_transactions_item_created` | Composite index on `(item_id, created_at)` for fast per-item chronological ledger queries. |
| `stock_transactions` | `ix_stock_transactions_user_created` | Composite index on `(user_id, created_at)` for fast per-user history queries. |
| `stock_transactions` | `FK item_id / user_id` | `ON DELETE RESTRICT` — preserves audit trail immutability by forbidding deletion of referenced items or users. |

---

## 5. Data Flow Diagram (DFD)

To capture both high-level system boundaries and the intricate offline-sync / ACID locking pipeline, the Data Flow Diagram is decomposed into **Level 0 (Context)**, **Level 1 (System Processes & Stores)**, and **Level 2 (Atomic Transaction & Offline Sync Engine)**.

### 5A. Level 0 — Context Diagram

![diagram](./diagrams-8.svg)

### 5B. Level 1 — System-Wide Data Flow Diagram

![diagram](./diagrams-9.svg)

### 5C. Level 2 — Detailed Atomic Stock Transaction & Offline Sync Pipeline

![diagram](./diagrams-10.svg)
