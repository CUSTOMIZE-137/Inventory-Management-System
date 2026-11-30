## 1. Deployment Diagram

The codebase supports **three production deployment topologies**: containerized multi-service **Docker Compose** ([docker-compose.yml](file:///E:/AnsB256/Inventory-Management-System/docker-compose.yml)), **Vercel Full-Stack + Neon Postgres** ([vercel.json](file:///E:/AnsB256/Inventory-Management-System/vercel.json)), and single-host **AWS EC2 with Caddy** ([Caddyfile](file:///E:/AnsB256/Inventory-Management-System/Caddyfile)).

### 1A. Primary Production Deployment (Client PWA & Docker Compose Stack)

```mermaid
flowchart TD
    subgraph ClientNode["Device: Mobile / Desktop Browser (Installed PWA)"]
        subgraph BrowserRuntime["Browser Execution Environment"]
            SPA["React 19 SPA - AppShell, Dashboards, TanStack Query"]
            SW["Service Worker - sw.ts / Workbox v7"]
            ScannerMod["Camera / Scanner - MediaDevices, BarcodeDetector, zxing-wasm"]
        end
        subgraph BrowserStorage["Client-Side Persistent Storage"]
            LS[("localStorage - JWT Token & Cached Profile")]
            IDB[("IndexedDB: InventoryPWA_v2 - items, transactionQueue, transactionsCache")]
            CacheAPI[("Cache Storage - Precache, app-shell-assets, items-catalog-cache")]
            BGSyncQ[("Workbox BackgroundSync - stock-transactions-queue")]
        end
    end

    subgraph OpsNode["Operator Workstation / Admin Shell"]
        CLI["Admin CLI - python -m app.cli create-superuser / create-user"]
        AlembicCLI["Alembic Migration Runner - alembic upgrade head"]
    end

    subgraph DockerHost["Docker Host: docker-compose.yml"]
        subgraph NginxContainer["Container: nginx - nginx:1.27-alpine - Port 80"]
            NginxProxy["Nginx Reverse Proxy & Static Server - frontend/nginx.conf"]
            StaticDist["Built Vite Assets - /usr/share/nginx/html"]
        end

        subgraph BackendContainer["Container: backend - python:3.12-slim - Port 8000"]
            Uvicorn["Uvicorn ASGI Server - 0.0.0.0:8000"]
            FastAPIApp["FastAPI App - app.main:app, CORS & Security Headers"]
            Routers["API Routers - /api/v1/auth, users, items, transactions, audit"]
            InvSvc["Inventory Service - Row Locks & Atomic Ledger"]
            RateLim["In-Memory Login Rate Limiter"]
            SQLA["SQLAlchemy 2.0 AsyncEngine - QueuePool size=5 overflow=10"]
        end

        subgraph DBContainer["Container: db - postgres:16-alpine - Port 5432"]
            Postgres["PostgreSQL 16 Server - inventory_db"]
            PGVol[("Docker Volume: pgdata - /var/lib/postgresql/data")]
        end
    end

    SPA --> LS
    SPA --> IDB
    SPA --> ScannerMod
    SPA --> SW
    SW --> CacheAPI
    SW --> BGSyncQ

    SW -->|"HTTPS / HTTP - Static Assets & /api/v1/*"| NginxProxy
    NginxProxy -->|"Serves SPA & PWA files"| StaticDist
    NginxProxy -->|"HTTP Proxy - /api/*, /health, /ready"| Uvicorn
    Uvicorn --> FastAPIApp
    FastAPIApp --> Routers
    Routers --> InvSvc
    Routers --> RateLim
    InvSvc --> SQLA
    Routers --> SQLA
    SQLA -->|"TCP 5432 - asyncpg driver"| Postgres
    Postgres --> PGVol

    CLI -->|"SQLAlchemy Async - direct DB"| Postgres
    AlembicCLI -->|"TCP 5432 - psycopg sync driver"| Postgres
```

### 1B. Cloud & Alternative Production Topologies (Vercel + Neon & AWS EC2 + Caddy)

```mermaid
flowchart LR
    Client["Client Browser / PWA"]

    subgraph VercelCloud["Topology B: Vercel Full-Stack + Neon Postgres (vercel.json)"]
        VEdge["Vercel Edge Network - HTTPS, Security Headers, Cache-Control"]
        VStatic["Vercel Static CDN - frontend/ Vite Build"]
        VFunc["Vercel Serverless Function - FastAPI app.main:app, NullPool, statement_cache_size=0"]
        subgraph NeonDB["Neon Managed PostgreSQL"]
            NeonPooler["PgBouncer Transaction Pooler - DATABASE_URL (-pooler)"]
            NeonDirect["Direct Compute Endpoint - DATABASE_URL_UNPOOLED"]
            NeonStorage[("Neon Lakebase Postgres Storage")]
        end
    end

    subgraph AWSEC2["Topology C: AWS EC2 Single-Host (Caddyfile)"]
        Caddy["Caddy Server - Port 443 Auto Let's Encrypt TLS, Zstd/Gzip, Security Headers"]
        EC2Dist["Static Files - /var/www/inventory-management-system/frontend/dist"]
        EC2Uvicorn["Uvicorn Process - 127.0.0.1:8001 --proxy-headers"]
        EC2DB[("PostgreSQL 16 or SQLite - asyncpg / aiosqlite")]
    end

    AlembicOps["Alembic & CLI Ops"]

    Client -->|"HTTPS :443"| VEdge
    VEdge -->|"/(.*) SPA & Static"| VStatic
    VEdge -->|"/api/*, /health, /ready, /docs"| VFunc
    VFunc -->|"TLS asyncpg - NullPool"| NeonPooler
    NeonPooler --> NeonStorage
    AlembicOps -->|"TLS psycopg sync DDL"| NeonDirect
    NeonDirect --> NeonStorage

    Client -->|"HTTPS :443"| Caddy
    Caddy -->|"try_files & /assets/*"| EC2Dist
    Caddy -->|"HTTP reverse_proxy /api/*, /health, /ready"| EC2Uvicorn
    EC2Uvicorn -->|"Local TCP / File I/O"| EC2DB
```

> [!NOTE]
> **Environment-Adaptive Database Engine Tuning** ([db.py](file:///E:/AnsB256/Inventory-Management-System/backend/app/db.py#L31-L65)):
> - **Long-lived servers (Docker / EC2)**: `QueuePool` (`pool_size=5`, `max_overflow=10`, `pool_pre_ping=True`) over `asyncpg`.
> - **Serverless (Vercel `VERCEL=1` / Neon `-pooler.`)**: `NullPool` + `statement_cache_size=0` to avoid frozen-socket leaks and PgBouncer `DuplicatePreparedStatementError`.
> - **Local Development / Testing (SQLite)**: `aiosqlite` with `PRAGMA foreign_keys=ON`, `PRAGMA busy_timeout=5000`, and in-process `_sqlite_item_locks` serialization.

---

## 2. Class Diagram

The class design is separated into **Backend Domain, Services & Schemas** and **Frontend PWA, Offline Storage & UI Components** to preserve readability while capturing all classes, attributes, methods, and relationships.

### 2A. Backend Domain Models, Services, Security & API Schemas

```mermaid
classDiagram
    direction TB

    class UserRole {
        <<enumeration>>
        ADMIN
        STORE_MANAGER
        REQUESTOR
    }

    class TransactionType {
        <<enumeration>>
        STOCK_IN
        STOCK_OUT
        ADJUSTMENT
    }

    class StockSource {
        <<enumeration>>
        PURCHASED
        DONATED
    }

    class Base {
        <<DeclarativeBase>>
    }

    class User {
        +str id
        +str full_name
        +str email
        +str hashed_password
        +UserRole role
        +bool is_active
        +datetime created_at
        +List~StockTransaction~ transactions
    }

    class Item {
        +str id
        +str sku
        +Optional~str~ barcode
        +str name
        +str category
        +str unit
        +Decimal current_stock
        +int reorder_level
        +datetime updated_at
        +List~StockTransaction~ transactions
    }

    class StockTransaction {
        +str id
        +str idempotency_key
        +str item_id
        +str user_id
        +TransactionType transaction_type
        +Optional~StockSource~ stock_source
        +Decimal quantity
        +Decimal previous_stock
        +Decimal remaining_stock
        +Optional~str~ notes
        +datetime created_at
        +Item item
        +User user
    }

    class Settings {
        +str database_url
        +Optional~str~ database_url_unpooled
        +SecretStr jwt_secret
        +int access_token_minutes
        +List~str~ cors_origins
        +int login_rate_limit_requests
        +int login_rate_limit_window_seconds
        +async_database_url() str
        +alembic_database_url() str
    }

    class DatabaseManager {
        <<module: app.db>>
        +_LazyEngineProxy engine
        +_LazySessionMakerProxy SessionLocal
        +get_engine() AsyncEngine
        +get_sessionmaker() async_sessionmaker
        +get_db() AsyncGenerator~AsyncSession~
        +reset_engine_cache() None
        -_configure_sqlite_pragmas(engine) None
    }

    class SecurityService {
        <<module: app.security>>
        +str ALGORITHM
        +PasswordHash password_hash
        -dict _login_attempts
        -Lock _rate_limit_lock
        +hash_password(password) str
        +verify_password(password, hashed) bool
        +create_access_token(subject, role) str
        +decode_token_subject(token) Optional~str~
        +check_login_rate_limit(key) None
        +reset_login_rate_limits() None
    }

    class AuthDependencies {
        <<module: app.dependencies>>
        +HTTPBearer bearer_scheme
        +current_user(credentials, session) User
        +require_roles(allowed_roles) Callable
    }

    class InventoryService {
        <<module: app.services.inventory>>
        -dict _sqlite_item_locks
        +record_stock_transaction(session, user, payload) Tuple
        +serialize_transaction(tx) TransactionRead
        -_enforce_transaction_rbac(user, tx_type) None
        -_load_transaction_by_key(session, key) Optional~StockTransaction~
        -_sqlite_write_guard(session, item_id) AsyncContextManager
        -_safe_uuid(raw) UUID
    }

    class TransactionCreate {
        <<Pydantic BaseModel>>
        +UUID idempotency_key
        +str item_id
        +TransactionType transaction_type
        +Optional~Decimal~ quantity
        +Optional~Decimal~ counted_stock
        +Optional~StockSource~ stock_source
        +Optional~str~ notes
        +validate_quantity_for_type() TransactionCreate
    }

    class ItemRead {
        <<Pydantic BaseModel>>
        +str id
        +str sku
        +Optional~str~ barcode
        +str name
        +str category
        +str unit
        +Decimal current_stock
        +int reorder_level
        +bool is_low_stock
        +datetime updated_at
        +from_model(item) ItemRead
    }

    class TransactionRead {
        <<Pydantic BaseModel>>
        +str id
        +UUID idempotency_key
        +str item_id
        +str item_sku
        +str item_name
        +str item_unit
        +str user_id
        +str user_full_name
        +str user_email
        +UserRole user_role
        +TransactionType transaction_type
        +Optional~StockSource~ stock_source
        +Decimal quantity
        +Decimal previous_stock
        +Decimal remaining_stock
        +Optional~str~ notes
        +datetime created_at
    }

    class TransactionSyncRequest {
        <<Pydantic BaseModel>>
        +List~TransactionCreate~ transactions
    }

    class TransactionSyncResponse {
        <<Pydantic BaseModel>>
        +List~TransactionSyncItemResult~ results
        +int created_count
        +int replayed_count
        +int rejected_count
    }

    class AuditSummaryRead {
        <<Pydantic BaseModel>>
        +int total_users
        +int active_users
        +dict users_by_role
        +int total_items
        +int low_stock_items
        +Decimal total_stock_units
        +int total_transactions
        +List~TransactionRead~ recent_transactions
    }

    Base <|-- User
    Base <|-- Item
    Base <|-- StockTransaction

    User "1" --> "0..*" StockTransaction : records
    Item "1" --> "0..*" StockTransaction : tracks history
    User --> UserRole : has role
    StockTransaction --> TransactionType : classified by
    StockTransaction --> StockSource : optional source

    DatabaseManager ..> Settings : reads URL
    SecurityService ..> Settings : reads secret & limits
    AuthDependencies ..> SecurityService : decodes JWT
    AuthDependencies ..> DatabaseManager : fetches live User
    AuthDependencies ..> User : authorizes

    InventoryService ..> Item : locks & updates current_stock
    InventoryService ..> StockTransaction : appends ledger row
    InventoryService ..> User : validates RBAC
    InventoryService ..> TransactionCreate : consumes
    InventoryService ..> TransactionRead : produces

    TransactionSyncRequest *-- TransactionCreate : contains 1..200
    TransactionSyncResponse ..> TransactionRead : embeds
    AuditSummaryRead ..> TransactionRead : includes recent
    ItemRead ..> Item : maps from
```

### 2B. Frontend PWA Client, Offline Storage & Component Architecture

```mermaid
classDiagram
    direction TB

    class Dexie {
        <<external library>>
        +version(n) Version
        +transaction(mode, tables, fn) Promise
    }

    class InventoryDatabase {
        +Table~ItemRead~ items
        +Table~QueuedTransaction~ transactionQueue
        +Table~TransactionRead~ transactionsCache
        +constructor()
    }

    class QueuedTransaction {
        <<interface>>
        +string idempotency_key
        +string item_id
        +string item_sku
        +string item_name
        +string item_unit
        +TransactionType transaction_type
        +Optional~StockSource~ stock_source
        +Optional~number~ quantity
        +Optional~number~ counted_stock
        +number previous_stock_preview
        +number remaining_stock_preview
        +Optional~string~ notes
        +number created_at
        +number attempts
        +Optional~string~ error
    }

    class SyncSummary {
        <<interface>>
        +number created
        +number replayed
        +number rejected
        +boolean networkFailed
        +boolean authExpired
        +Optional~string~ lastError
    }

    class SyncService {
        <<module: src/sync.ts>>
        +enqueueOfflineTransaction(input) Promise~QueuedTransaction~
        +syncTransactionQueue() Promise~SyncSummary~
        +discardQueuedTransaction(key) Promise~void~
        +clearRejectedTransactions() Promise~number~
        +loadItemsOfflineFirst() Promise
        +loadTransactionsOfflineFirst(limit) Promise
    }

    class AuthService {
        <<module: src/auth.ts>>
        +getStoredToken() Optional~string~
        +setStoredToken(token) void
        +getCachedUser() Optional~UserRead~
        +setCachedUser(user) void
        +authHeaders(extra) Record
        +loginRequest(email, password) Promise~TokenResponse~
        +fetchCurrentUser() Promise~UserRead~
        +parseErrorDetail(response) Promise~string~
    }

    class BarcodeScannerService {
        <<module: src/scanner.ts>>
        +startVideoStream(video) Promise~void~
        +stopVideoStream(video) void
        +scanVideo(video) Promise~string~
    }

    class AppShell {
        <<React Component>>
        -Optional~string~ token
        -Optional~UserRead~ user
        -boolean online
        -List~QueuedTransaction~ queue
        -boolean syncing
        +handleLogin(event) Promise~void~
        +handleSignOut() void
        +runSync() Promise~void~
        +handleDiscardQueued(key) Promise~void~
        +handleClearRejected() Promise~void~
    }

    class AdminDashboard {
        <<React Component>>
        +UserRead currentUser
        -AdminTab activeTab
        +handleCreateUser(event) Promise~void~
        +handlePatchUser(target, patch) Promise~void~
        +handleDeleteUser(target) Promise~void~
        +refreshAll() Promise~void~
    }

    class StoreManagerDashboard {
        <<React Component>>
        +boolean online
        +boolean syncing
        +List~QueuedTransaction~ queue
        +handleSaveItem(event) Promise~void~
        +handleStockInSubmit(event) Promise~void~
        +handleAdjustmentSubmit(event) Promise~void~
        +handleBarcodeDetected(code) void
    }

    class RequestorDashboard {
        <<React Component>>
        +boolean online
        +boolean syncing
        +List~QueuedTransaction~ queue
        -Record cart
        +setCartQty(item, nextQty) void
        +handleSubmitTakeOut(event) Promise~void~
        +handleBarcodeDetected(code) void
    }

    class SyncQueuePanel {
        <<React Component>>
        +List~QueuedTransaction~ queue
        +boolean online
        +boolean syncing
        +onSyncNow() void
        +onDiscard(key) void
        +onClearRejected() void
    }

    class BarcodeScannerModal {
        <<React Component>>
        +boolean open
        +onClose() void
        +onDetected(code) void
        +handleCapture() Promise~void~
    }

    Dexie <|-- InventoryDatabase
    InventoryDatabase *-- QueuedTransaction : stores in transactionQueue
    SyncService --> InventoryDatabase : reads & writes
    SyncService --> AuthService : attaches Bearer JWT
    SyncService ..> SyncSummary : returns

    AppShell --> AuthService : authenticates
    AppShell --> SyncService : auto-syncs on reconnect
    AppShell --> InventoryDatabase : watches queue
    AppShell *-- AdminDashboard : renders for ADMIN
    AppShell *-- StoreManagerDashboard : renders for STORE_MANAGER
    AppShell *-- RequestorDashboard : renders for REQUESTOR

    StoreManagerDashboard --> SyncService : enqueues STOCK_IN / ADJUSTMENT
    StoreManagerDashboard *-- SyncQueuePanel : displays outbox
    StoreManagerDashboard *-- BarcodeScannerModal : scans SKU/barcode

    RequestorDashboard --> SyncService : enqueues STOCK_OUT
    RequestorDashboard *-- SyncQueuePanel : displays outbox
    RequestorDashboard *-- BarcodeScannerModal : scans SKU/barcode

    BarcodeScannerModal --> BarcodeScannerService : controls camera & decodes
```

---

## 3. Use Case Diagram

All system capabilities are strictly partitioned across **three application RBAC roles** (`ADMIN`, `STORE_MANAGER`, `REQUESTOR`), an **Operations CLI Actor** (`System Operator`), and the **Service Worker / Background Sync** secondary actor.

```mermaid
flowchart LR
    Admin["Actor: System Administrator (ADMIN)"]
    Manager["Actor: Store Manager (STORE_MANAGER)"]
    Requestor["Actor: Requestor (REQUESTOR)"]
    Operator["Actor: System Operator (CLI)"]
    SWActor["System Actor: Workbox Service Worker"]

    subgraph SystemBoundary["Inventory Management System (PWA + FastAPI API)"]
        subgraph AuthGroup["Authentication & Session"]
            UC01(["UC-01: Sign In with Email & Password"])
            UC02(["UC-02: Validate Session / Offline Profile Boot"])
            UC03(["UC-03: Sign Out & Clear Local Session"])
        end

        subgraph AdminGroup["Governance & Read-Only Oversight"]
            UC04(["UC-04: Provision User Account"])
            UC05(["UC-05: Assign or Change User Role"])
            UC06(["UC-06: Activate or Deactivate User"])
            UC07(["UC-07: Reset User Password"])
            UC08(["UC-08: Delete Unused User Account"])
            UC09(["UC-09: View System Audit KPIs"])
            UC10(["UC-10: Inspect Catalog & Low-Stock Alerts"])
            UC11(["UC-11: Inspect Global Immutable Ledger"])
        end

        subgraph ManagerGroup["Catalog & Store Operations"]
            UC12(["UC-12: Register New Catalog Item"])
            UC13(["UC-13: Edit Catalog Item Metadata"])
            UC14(["UC-14: Record Incoming Stock (STOCK_IN)"])
            UC15(["UC-15: Reconcile Verified Count (ADJUSTMENT)"])
            UC16(["UC-16: View Store Movement Ledger"])
        end

        subgraph RequestorGroup["Stock Lookup & Issue"]
            UC17(["UC-17: Browse & Filter Available Stock"])
            UC18(["UC-18: Build Take-Out Cart & Preview Remaining"])
            UC19(["UC-19: Submit Stock Take-Out (STOCK_OUT)"])
            UC20(["UC-20: View Personal Take-Out History"])
        end

        subgraph CoreEngineGroup["Shared Offline, Scanning & Ledger Engine"]
            UC21(["UC-21: Scan Barcode or QR Code"])
            UC22(["UC-22: Queue Transaction in IndexedDB"])
            UC23(["UC-23: Sync Offline Queue via Idempotent Replay"])
            UC24(["UC-24: Discard or Clear Rejected Queue Items"])
            UC25(["UC-25: Calculate Atomic Stock & Append Ledger"])
        end

        subgraph OpsGroup["CLI & Infrastructure Operations"]
            UC26(["UC-26: Bootstrap Initial ADMIN Superuser"])
            UC27(["UC-27: Run Alembic Schema Migrations"])
            UC28(["UC-28: Probe Health & DB Readiness"])
        end
    end

    %% Authentication associations
    Admin --> UC01
    Admin --> UC02
    Admin --> UC03
    Manager --> UC01
    Manager --> UC02
    Manager --> UC03
    Requestor --> UC01
    Requestor --> UC02
    Requestor --> UC03

    %% Admin associations
    Admin --> UC04
    Admin --> UC05
    Admin --> UC06
    Admin --> UC07
    Admin --> UC08
    Admin --> UC09
    Admin --> UC10
    Admin --> UC11

    %% Store Manager associations
    Manager --> UC12
    Manager --> UC13
    Manager --> UC14
    Manager --> UC15
    Manager --> UC16
    Manager --> UC10
    Manager --> UC24

    %% Requestor associations
    Requestor --> UC17
    Requestor --> UC18
    Requestor --> UC19
    Requestor --> UC20
    Requestor --> UC24

    %% Operator & Service Worker associations
    Operator --> UC26
    Operator --> UC27
    Operator --> UC28
    SWActor --> UC23

    %% Include & Extend relationships
    UC14 -. "«include»" .-> UC22
    UC15 -. "«include»" .-> UC22
    UC19 -. "«include»" .-> UC22
    UC19 -. "«include»" .-> UC18
    UC22 -. "«extend» on reconnect / online" .-> UC23
    UC23 -. "«include»" .-> UC25
    UC21 -. "«extend» camera lookup" .-> UC14
    UC21 -. "«extend» camera lookup" .-> UC18
```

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

```mermaid
erDiagram
    USERS ||--o{ STOCK_TRANSACTIONS : "records (ON DELETE RESTRICT)"
    ITEMS ||--o{ STOCK_TRANSACTIONS : "tracks balance history (ON DELETE RESTRICT)"

    USERS {
        varchar_36 id PK "UUIDv4 primary key"
        varchar_200 full_name "NOT NULL"
        varchar_320 email UK "NOT NULL, UNIQUE, INDEX"
        varchar_512 hashed_password "NOT NULL, Argon2id hash"
        enum_user_role role "NOT NULL: ADMIN | STORE_MANAGER | REQUESTOR"
        boolean is_active "NOT NULL, default TRUE"
        timestamptz created_at "NOT NULL, UTC timestamp"
    }

    ITEMS {
        varchar_36 id PK "UUIDv4 primary key"
        varchar_80 sku UK "NOT NULL, UNIQUE, INDEX, uppercase"
        varchar_128 barcode UK "NULLABLE, UNIQUE, INDEX"
        varchar_240 name "NOT NULL"
        varchar_120 category "NOT NULL, INDEX, default General"
        varchar_32 unit "NOT NULL, default pcs"
        numeric_18_3 current_stock "NOT NULL, CHECK >= 0, default 0"
        integer reorder_level "NOT NULL, CHECK >= 0, default 5"
        timestamptz updated_at "NOT NULL, UTC timestamp"
    }

    STOCK_TRANSACTIONS {
        varchar_36 id PK "UUIDv4 primary key"
        varchar_36 idempotency_key UK "NOT NULL, UNIQUE client UUIDv4"
        varchar_36 item_id FK "NOT NULL, INDEX, RESTRICT"
        varchar_36 user_id FK "NOT NULL, INDEX, RESTRICT"
        enum_transaction_type transaction_type "NOT NULL, INDEX: STOCK_IN | STOCK_OUT | ADJUSTMENT"
        enum_stock_source stock_source "NULLABLE, INDEX: purchased | donated"
        numeric_18_3 quantity "NOT NULL, CHECK > 0"
        numeric_18_3 previous_stock "NOT NULL, CHECK >= 0"
        numeric_18_3 remaining_stock "NOT NULL, CHECK >= 0"
        text notes "NULLABLE, max 1000 chars via API"
        timestamptz created_at "NOT NULL, INDEX, UTC timestamp"
    }
```

### 4B. Client-Side Offline IndexedDB ERD (`InventoryPWA_v2` via Dexie.js)

```mermaid
erDiagram
    IDB_ITEMS ||--o{ IDB_TRANSACTION_QUEUE : "referenced by pending offline deltas"
    IDB_ITEMS ||--o{ IDB_TRANSACTIONS_CACHE : "referenced by cached ledger rows"

    IDB_ITEMS {
        string id PK "Server Item UUID"
        string sku "INDEX"
        string barcode "INDEX, nullable"
        string name "Item display name"
        string category "INDEX"
        string unit "Measurement unit"
        number current_stock "Server stock + optimistic local deltas"
        number reorder_level "Threshold"
        boolean is_low_stock "Derived flag"
        string updated_at "INDEX, ISO-8601 timestamp"
    }

    IDB_TRANSACTION_QUEUE {
        string idempotency_key PK "Client-generated UUIDv4"
        string item_id FK "INDEX -> IDB_ITEMS.id"
        string item_sku "Denormalized snapshot"
        string item_name "Denormalized snapshot"
        string item_unit "Denormalized snapshot"
        string transaction_type "INDEX: STOCK_IN | STOCK_OUT | ADJUSTMENT"
        string stock_source "purchased | donated | null"
        number quantity "Positive delta for IN/OUT"
        number counted_stock "Target stock for ADJUSTMENT"
        number previous_stock_preview "Optimistic before balance"
        number remaining_stock_preview "Optimistic after balance"
        string notes "Optional note"
        number created_at "INDEX, epoch ms for FIFO ordering"
        number attempts "Retry counter"
        string error "Server rejection detail if rejected"
    }

    IDB_TRANSACTIONS_CACHE {
        string id PK "Server StockTransaction UUID"
        string idempotency_key "Original UUIDv4"
        string item_id FK "INDEX -> IDB_ITEMS.id"
        string user_id "INDEX, server User UUID"
        string transaction_type "STOCK_IN | STOCK_OUT | ADJUSTMENT"
        string stock_source "purchased | donated | null"
        number quantity "Applied delta"
        number previous_stock "Authoritative before snapshot"
        number remaining_stock "Authoritative after snapshot"
        string created_at "INDEX, ISO-8601 timestamp"
    }
```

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

```mermaid
flowchart LR
    Admin["External Entity: System Administrator (ADMIN)"]
    Manager["External Entity: Store Manager (STORE_MANAGER)"]
    Requestor["External Entity: Requestor (REQUESTOR)"]
    Operator["External Entity: System Operator (CLI)"]
    Camera["External Entity: Device Rear Camera"]

    System(("0.0 Inventory Management System - PWA & FastAPI API"))

    Admin -->|"Credentials, User Provisioning/Role/Status/Reset/Delete Requests"| System
    System -->|"JWT Session, Audit KPIs, User Directory, Read-Only Catalog & Ledger"| Admin

    Manager -->|"Credentials, Item Metadata, STOCK_IN & ADJUSTMENT Entries, Queue Actions"| System
    System -->|"JWT Session, Live/Cached Catalog, Low-Stock Alerts, Store Ledger, Sync Status"| Manager

    Requestor -->|"Credentials, Search Queries, STOCK_OUT Cart & Notes, Queue Actions"| System
    System -->|"JWT Session, Available Stock, Remaining Preview, Take-Out Receipt, Personal History"| Requestor

    Camera -->|"Live Video Frames (EAN-13, EAN-8, Code-128, QR)"| System
    System -->|"Camera Stream Activation / Stop Signals"| Camera

    Operator -->|"CLI Superuser/User Commands, Alembic DDL Migrations, Health Probes"| System
    System -->|"Account Confirmation, Migration Status, Health/Readiness JSON"| Operator
```

### 5B. Level 1 — System-Wide Data Flow Diagram

```mermaid
flowchart TD
    %% External Entities
    Admin["External: System Administrator"]
    Manager["External: Store Manager"]
    Requestor["External: Requestor"]
    Operator["External: System Operator"]
    Camera["External: Device Camera"]

    %% Processes
    P1(("1.0 Authenticate & Authorize Request"))
    P2(("2.0 Manage Users & RBAC Lifecycle"))
    P3(("3.0 Manage Catalog & Barcode Lookup"))
    P4(("4.0 Capture & Queue Stock Movements"))
    P5(("5.0 Synchronize Offline Outbox & Cache"))
    P6(("6.0 Execute Atomic Stock Ledger Mutation"))
    P7(("7.0 Aggregate Audit KPIs & Ledger Views"))

    %% Data Stores
    D1[("D1: Server DB - users")]
    D2[("D2: Server DB - items")]
    D3[("D3: Server DB - stock_transactions")]
    D4[("D4: Browser localStorage - JWT & Profile")]
    D5[("D5: IndexedDB InventoryPWA_v2")]
    D6[("D6: Workbox Cache & BackgroundSync Queue")]
    D7[("D7: In-Memory Login Rate Limiter")]

    %% Auth Flows
    Admin -->|"Email & Password / Bearer JWT"| P1
    Manager -->|"Email & Password / Bearer JWT"| P1
    Requestor -->|"Email & Password / Bearer JWT"| P1
    P1 <-->|"Sliding-Window Attempt Count"| D7
    P1 <-->|"Verify Argon2id Hash & Active Role"| D1
    P1 -->|"Issued HS256 JWT & UserRead"| D4
    P1 -->|"Authenticated User Context"| P2
    P1 -->|"Authenticated User Context"| P3
    P1 -->|"Authenticated User Context"| P6
    P1 -->|"Authenticated User Context"| P7

    %% User Governance Flows
    Admin -->|"Create/Patch/Delete User Commands"| P2
    Operator -->|"CLI create-superuser / create-user"| P2
    P2 <-->|"Insert/Update/Delete User Records"| D1
    P2 -->|"Check Referenced Ledger Count"| D3
    P2 -->|"Updated User List & Status"| Admin

    %% Catalog & Barcode Flows
    Manager -->|"Create/Edit Item Metadata (Online)"| P3
    Camera -->|"Video Frame"| P3
    P3 <-->|"Read/Write SKU, Barcode, Reorder Level"| D2
    P3 -->|"Catalog Items & Lookup Results"| D6
    P3 -->|"Item Catalog & Barcode Match"| Manager
    P3 -->|"Available Stock & Barcode Match"| Requestor

    %% Offline Capture & Sync Flows
    Manager -->|"STOCK_IN / ADJUSTMENT Payload"| P4
    Requestor -->|"STOCK_OUT Cart Payload"| P4
    P4 -->|"UUIDv4 QueuedTransaction & Optimistic Stock"| D5
    P4 -->|"Instant Receipt & Updated Preview"| Manager
    P4 -->|"Instant Receipt & Updated Preview"| Requestor

    D5 <-->|"FIFO Pending Queue & Catalog Cache"| P5
    D4 -->|"Bearer JWT Header"| P5
    P5 <-->|"Fallback Replay on Network Drop"| D6
    P5 -->|"Batch POST /api/v1/transactions/sync"| P6
    P6 -->|"Per-Item Sync Results (created/replayed/rejected)"| P5
    P5 -->|"Synced Catalog & Ledger Snapshot"| D5

    %% Atomic Stock Execution Flows
    P6 <-->|"SELECT FOR UPDATE & Update current_stock"| D2
    P6 <-->|"Idempotency Lookup & Append Ledger Row"| D3

    %% Audit & Reporting Flows
    Admin -->|"Audit KPI & Global Ledger Queries"| P7
    Manager -->|"Store Ledger Queries"| P7
    Requestor -->|"Personal History Query"| P7
    P7 -->|"Read Users Count & Role Breakdown"| D1
    P7 -->|"Read Total Units & Low-Stock Count"| D2
    P7 -->|"Read Scoped / Global Transactions"| D3
    P7 -->|"KPIs & Immutable Audit Trail"| Admin
    P7 -->|"Full Movement Ledger"| Manager
    P7 -->|"Personal Take-Out History"| Requestor
```

### 5C. Level 2 — Detailed Atomic Stock Transaction & Offline Sync Pipeline

```mermaid
flowchart TD
    UserSubmit["Store Manager or Requestor submits STOCK_IN / ADJUSTMENT / STOCK_OUT"]

    subgraph ClientPipeline["Client PWA: Offline-First Capture & Reconciliation (src/sync.ts & src/sw.ts)"]
        P41(("4.1 Compute Optimistic Preview & Generate UUIDv4 Key"))
        P42(("4.2 Atomic Dexie Write: Queue Outbox & Preview Stock"))
        D5Queue[("D5a: IndexedDB transactionQueue")]
        D5Items[("D5b: IndexedDB items")]
        D5Cache[("D5c: IndexedDB transactionsCache")]
        P51(("5.1 Online Check & FIFO Batch Builder"))
        P52(("5.2 Workbox NetworkOnly + BackgroundSyncPlugin"))
        P53(("5.3 Reconcile Sync Results"))
    end

    subgraph ServerPipeline["FastAPI Backend: Atomic ACID Ledger Engine (services/inventory.py)"]
        P61(("6.1 JWT Auth & Role Separation Guard"))
        P62(("6.2 Fast-Path Idempotency Check"))
        P63(("6.3 Acquire Row Lock - SELECT FOR UPDATE / SQLite Lock"))
        P64(("6.4 Validate Stock Availability & Compute Remaining"))
        P65(("6.5 SAVEPOINT Atomic Update & Ledger Insert"))
        D2Server[("D2: Server DB items")]
        D3Server[("D3: Server DB stock_transactions")]
    end

    UserSubmit --> P41
    P41 -->|"QueuedTransaction + idempotency_key"| P42
    P42 -->|"Put entry"| D5Queue
    P42 -->|"Optimistic current_stock"| D5Items
    D5Queue -->|"Ordered by created_at"| P51
    P51 -->|"POST /api/v1/transactions/sync"| P52
    P52 -->|"Network Up: Forward Request"| P61
    P52 -. "Network Down: Retain in stock-transactions-queue" .-> P53

    P61 -->|"403 if wrong role for tx type"| P53
    P61 -->|"Authorized User + Payload"| P62
    P62 <-->|"Query by idempotency_key"| D3Server
    P62 -->|"Duplicate found: status=replayed"| P53
    P62 -->|"New key"| P63
    P63 <-->|"Lock item row & refresh balance"| D2Server
    P63 -->|"Locked Item + previous_stock"| P64
    P64 -->|"STOCK_OUT > current_stock or unchanged count: status=rejected"| P53
    P64 -->|"Valid quantity & remaining_stock >= 0"| P65
    P65 -->|"Update current_stock & updated_at"| D2Server
    P65 -->|"INSERT immutable ledger row"| D3Server
    P65 -->|"status=created + TransactionRead"| P53

    P53 -->|"created / replayed: Delete from queue"| D5Queue
    P53 -->|"created / replayed: Update authoritative stock"| D5Items
    P53 -->|"created / replayed: Cache ledger row"| D5Cache
    P53 -->|"rejected: Persist error & increment attempts"| D5Queue
```
