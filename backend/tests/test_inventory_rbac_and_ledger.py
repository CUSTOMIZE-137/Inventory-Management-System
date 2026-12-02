import asyncio
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from httpx import AsyncClient
from sqlalchemy import create_engine, inspect, text

from app.cli import create_superuser, list_users, reset_user_password
from app.config import get_settings, to_async_database_url
from app.models import StockSource, StockTransaction, User, UserRole


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _create_sample_item(client: AsyncClient, manager_token: str, sku: str = "SKU-100") -> dict:
    resp = await client.post(
        "/api/v1/items",
        headers=_auth(manager_token),
        json={
            "sku": sku,
            "barcode": f"BC-{sku}",
            "name": "Surgical Gloves",
            "category": "Medical",
            "unit": "boxes",
            "reorder_level": 5,
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


# ---------------------------------------------------------------------------
# 1. RBAC Enforcement Tests
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_rbac_requestor_forbidden_from_stock_in_catalog_and_user_management(
    client: AsyncClient, seeded_users: dict[str, dict[str, str]]
):
    mgr = seeded_users["manager"]["token"]
    req = seeded_users["requestor"]["token"]

    item = await _create_sample_item(client, mgr, sku="RBAC-001")

    # Requestor cannot create or edit catalog items
    res_create_item = await client.post(
        "/api/v1/items",
        headers=_auth(req),
        json={"sku": "HACK-1", "name": "Unauthorized Item", "category": "General", "unit": "pcs"},
    )
    assert res_create_item.status_code == 403

    res_edit_item = await client.patch(
        f"/api/v1/items/{item['id']}",
        headers=_auth(req),
        json={"name": "Tampered"},
    )
    assert res_edit_item.status_code == 403

    # Requestor gets 403 when attempting STOCK_IN or ADJUSTMENT
    res_stock_in = await client.post(
        "/api/v1/transactions",
        headers=_auth(req),
        json={
            "idempotency_key": str(uuid4()),
            "item_id": item["id"],
            "transaction_type": "STOCK_IN",
            "quantity": 10,
        },
    )
    assert res_stock_in.status_code == 403

    res_adjust = await client.post(
        "/api/v1/transactions",
        headers=_auth(req),
        json={
            "idempotency_key": str(uuid4()),
            "item_id": item["id"],
            "transaction_type": "ADJUSTMENT",
            "counted_stock": 20,
        },
    )
    assert res_adjust.status_code == 403

    # Requestor gets 403 on user management and admin audit summary
    assert (await client.get("/api/v1/users", headers=_auth(req))).status_code == 403
    assert (
        await client.post(
            "/api/v1/users",
            headers=_auth(req),
            json={
                "full_name": "Rogue",
                "email": "rogue@test.local",
                "password": "Password123!",
                "role": "ADMIN",
            },
        )
    ).status_code == 403
    assert (await client.get("/api/v1/audit/summary", headers=_auth(req))).status_code == 403


@pytest.mark.asyncio
async def test_rbac_store_manager_forbidden_from_user_management_and_stock_out(
    client: AsyncClient, seeded_users: dict[str, dict[str, str]]
):
    mgr = seeded_users["manager"]["token"]
    item = await _create_sample_item(client, mgr, sku="RBAC-002")

    # Store Manager gets 403 on user management and admin oversight
    assert (await client.get("/api/v1/users", headers=_auth(mgr))).status_code == 403
    assert (
        await client.post(
            "/api/v1/users",
            headers=_auth(mgr),
            json={
                "full_name": "Unauthorized",
                "email": "unauth@test.local",
                "password": "Password123!",
                "role": "REQUESTOR",
            },
        )
    ).status_code == 403
    assert (await client.get("/api/v1/audit/summary", headers=_auth(mgr))).status_code == 403

    # Store Manager cannot log STOCK_OUT (reserved for Requestors)
    res_stock_out = await client.post(
        "/api/v1/transactions",
        headers=_auth(mgr),
        json={
            "idempotency_key": str(uuid4()),
            "item_id": item["id"],
            "transaction_type": "STOCK_OUT",
            "quantity": 1,
        },
    )
    assert res_stock_out.status_code == 403


@pytest.mark.asyncio
async def test_rbac_admin_user_lifecycle_and_global_audit_oversight(
    client: AsyncClient, seeded_users: dict[str, dict[str, str]]
):
    admin = seeded_users["admin"]["token"]
    mgr = seeded_users["manager"]["token"]
    req1 = seeded_users["requestor"]["token"]
    req2 = seeded_users["requestor2"]["token"]

    # Admin creates a new user, changes role, resets password, deactivates
    create_res = await client.post(
        "/api/v1/users",
        headers=_auth(admin),
        json={
            "full_name": "Eve Operator",
            "email": "eve@test.local",
            "password": "InitialPassword123!",
            "role": "REQUESTOR",
        },
    )
    assert create_res.status_code == 201
    eve = create_res.json()
    assert eve["role"] == "REQUESTOR"
    assert eve["is_active"] is True

    # Promote Eve to STORE_MANAGER and reset password
    patch_res = await client.patch(
        f"/api/v1/users/{eve['id']}",
        headers=_auth(admin),
        json={"role": "STORE_MANAGER", "password": "NewPassword456!"},
    )
    assert patch_res.status_code == 200
    assert patch_res.json()["role"] == "STORE_MANAGER"

    # Eve logs in with the reset password
    login_res = await client.post(
        "/api/v1/auth/login",
        json={"email": "eve@test.local", "password": "NewPassword456!"},
    )
    assert login_res.status_code == 200
    eve_token = login_res.json()["access_token"]

    # Admin deactivates Eve; existing JWT is immediately invalidated
    deact_res = await client.patch(
        f"/api/v1/users/{eve['id']}",
        headers=_auth(admin),
        json={"is_active": False},
    )
    assert deact_res.status_code == 200
    assert deact_res.json()["is_active"] is False
    assert (await client.get("/api/v1/auth/me", headers=_auth(eve_token))).status_code == 401

    # Stock activity by manager & two requestors
    item = await _create_sample_item(client, mgr, sku="AUDIT-01")
    await client.post(
        "/api/v1/transactions",
        headers=_auth(mgr),
        json={
            "idempotency_key": str(uuid4()),
            "item_id": item["id"],
            "transaction_type": "STOCK_IN",
            "quantity": 20,
            "notes": "Supplier delivery",
        },
    )
    await client.post(
        "/api/v1/transactions",
        headers=_auth(req1),
        json={
            "idempotency_key": str(uuid4()),
            "item_id": item["id"],
            "transaction_type": "STOCK_OUT",
            "quantity": 3,
            "notes": "Ward A",
        },
    )
    await client.post(
        "/api/v1/transactions",
        headers=_auth(req2),
        json={
            "idempotency_key": str(uuid4()),
            "item_id": item["id"],
            "transaction_type": "STOCK_OUT",
            "quantity": 2,
            "notes": "Ward B",
        },
    )

    # Requestor 1 sees ONLY their own take-out history
    req1_history = (await client.get("/api/v1/transactions", headers=_auth(req1))).json()
    assert len(req1_history) == 1
    assert req1_history[0]["notes"] == "Ward A"

    # Admin sees ALL transactions in global audit log and audit summary
    admin_history = (await client.get("/api/v1/transactions", headers=_auth(admin))).json()
    assert len(admin_history) == 3

    summary_res = await client.get("/api/v1/audit/summary", headers=_auth(admin))
    assert summary_res.status_code == 200
    summary = summary_res.json()
    assert summary["total_transactions"] == 3
    assert summary["total_items"] == 1
    assert summary["total_stock_units"] == 15

    # Admin can view catalog items and low-stock alerts, but cannot create/edit items or mutate stock
    admin_items = await client.get("/api/v1/items", headers=_auth(admin))
    assert admin_items.status_code == 200
    assert len(admin_items.json()) == 1

    admin_low_stock = await client.get("/api/v1/items?low_stock_only=true", headers=_auth(admin))
    assert admin_low_stock.status_code == 200

    assert (
        await client.post(
            "/api/v1/items",
            headers=_auth(admin),
            json={"sku": "ADMIN-NOPE", "name": "Forbidden", "category": "General", "unit": "pcs"},
        )
    ).status_code == 403
    assert (
        await client.patch(
            f"/api/v1/items/{item['id']}",
            headers=_auth(admin),
            json={"name": "Admin Edit Forbidden"},
        )
    ).status_code == 403
    for tx_type, extra in [
        ("STOCK_IN", {"quantity": 1}),
        ("STOCK_OUT", {"quantity": 1}),
        ("ADJUSTMENT", {"counted_stock": 1}),
    ]:
        res = await client.post(
            "/api/v1/transactions",
            headers=_auth(admin),
            json={
                "idempotency_key": str(uuid4()),
                "item_id": item["id"],
                "transaction_type": tx_type,
                **extra,
            },
        )
        assert res.status_code == 403

    # Non-admins cannot delete users
    assert (await client.delete(f"/api/v1/users/{eve['id']}", headers=_auth(mgr))).status_code == 403
    assert (await client.delete(f"/api/v1/users/{eve['id']}", headers=_auth(req1))).status_code == 403

    # Admin cannot delete themselves
    self_del = await client.delete(
        f"/api/v1/users/{seeded_users['admin']['id']}", headers=_auth(admin)
    )
    assert self_del.status_code == 400

    # Admin cannot delete a user with immutable ledger transactions (409 Conflict)
    used_del = await client.delete(
        f"/api/v1/users/{seeded_users['manager']['id']}", headers=_auth(admin)
    )
    assert used_del.status_code == 409
    assert "immutable ledger" in used_del.json()["detail"].lower()

    # Admin CAN permanently delete a user with no ledger transactions (Eve)
    del_res = await client.delete(f"/api/v1/users/{eve['id']}", headers=_auth(admin))
    assert del_res.status_code == 204
    users_after = (await client.get("/api/v1/users", headers=_auth(admin))).json()
    assert all(u["id"] != eve["id"] for u in users_after)


# ---------------------------------------------------------------------------
# 2. Automatic Stock Calculation & Negative-Stock Prevention Tests
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_automatic_stock_calculation_and_insufficient_stock_400(
    client: AsyncClient, seeded_users: dict[str, dict[str, str]]
):
    mgr = seeded_users["manager"]["token"]
    req = seeded_users["requestor"]["token"]

    item = await _create_sample_item(client, mgr, sku="CALC-01")
    assert item["current_stock"] == 0

    # STOCK_IN +25
    tx_in = await client.post(
        "/api/v1/transactions",
        headers=_auth(mgr),
        json={
            "idempotency_key": str(uuid4()),
            "item_id": item["id"],
            "transaction_type": "STOCK_IN",
            "quantity": 25,
            "notes": "Opening batch",
        },
    )
    assert tx_in.status_code == 201
    in_body = tx_in.json()
    assert in_body["previous_stock"] == 0
    assert in_body["remaining_stock"] == 25
    assert in_body["quantity"] == 25

    # STOCK_OUT -10
    tx_out = await client.post(
        "/api/v1/transactions",
        headers=_auth(req),
        json={
            "idempotency_key": str(uuid4()),
            "item_id": item["id"],
            "transaction_type": "STOCK_OUT",
            "quantity": 10,
            "notes": "Clinic dispatch",
        },
    )
    assert tx_out.status_code == 201
    out_body = tx_out.json()
    assert out_body["previous_stock"] == 25
    assert out_body["remaining_stock"] == 15

    # STOCK_OUT -20 exceeds remaining 15 -> 400 Bad Request stating exact available quantity
    tx_over = await client.post(
        "/api/v1/transactions",
        headers=_auth(req),
        json={
            "idempotency_key": str(uuid4()),
            "item_id": item["id"],
            "transaction_type": "STOCK_OUT",
            "quantity": 20,
        },
    )
    assert tx_over.status_code == 400
    assert "15" in tx_over.json()["detail"]

    # Verified stock count ADJUSTMENT to 12
    tx_adj = await client.post(
        "/api/v1/transactions",
        headers=_auth(mgr),
        json={
            "idempotency_key": str(uuid4()),
            "item_id": item["id"],
            "transaction_type": "ADJUSTMENT",
            "counted_stock": 12,
            "notes": "Monthly physical recount",
        },
    )
    assert tx_adj.status_code == 201
    adj_body = tx_adj.json()
    assert adj_body["previous_stock"] == 15
    assert adj_body["remaining_stock"] == 12
    assert adj_body["quantity"] == 3

    # Live item balance matches 12
    live_item = (await client.get(f"/api/v1/items/{item['id']}", headers=_auth(req))).json()
    assert live_item["current_stock"] == 12


@pytest.mark.asyncio
async def test_concurrent_stock_out_cannot_push_stock_negative(
    client: AsyncClient, seeded_users: dict[str, dict[str, str]]
):
    mgr = seeded_users["manager"]["token"]
    req = seeded_users["requestor"]["token"]

    item = await _create_sample_item(client, mgr, sku="CONC-01")

    # Seed exactly 5 units
    seed_res = await client.post(
        "/api/v1/transactions",
        headers=_auth(mgr),
        json={
            "idempotency_key": str(uuid4()),
            "item_id": item["id"],
            "transaction_type": "STOCK_IN",
            "quantity": 5,
        },
    )
    assert seed_res.status_code == 201

    # Fire 6 concurrent STOCK_OUT requests of 2 units each (total requested = 12, only 5 available).
    # At most 2 can succeed (leaving 1 unit), and 4 must fail with 400 Bad Request.
    async def attempt_take_out():
        return await client.post(
            "/api/v1/transactions",
            headers=_auth(req),
            json={
                "idempotency_key": str(uuid4()),
                "item_id": item["id"],
                "transaction_type": "STOCK_OUT",
                "quantity": 2,
            },
        )

    responses = await asyncio.gather(*(attempt_take_out() for _ in range(6)))
    statuses = sorted(r.status_code for r in responses)
    assert statuses == [201, 201, 400, 400, 400, 400]

    live_item = (await client.get(f"/api/v1/items/{item['id']}", headers=_auth(req))).json()
    assert live_item["current_stock"] == 1


# ---------------------------------------------------------------------------
# 3. Idempotent Offline Replay Tests
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_idempotent_offline_replay_single_and_batch_sync(
    client: AsyncClient, seeded_users: dict[str, dict[str, str]]
):
    mgr = seeded_users["manager"]["token"]
    req = seeded_users["requestor"]["token"]

    item = await _create_sample_item(client, mgr, sku="IDEMP-01")
    await client.post(
        "/api/v1/transactions",
        headers=_auth(mgr),
        json={
            "idempotency_key": str(uuid4()),
            "item_id": item["id"],
            "transaction_type": "STOCK_IN",
            "quantity": 10,
        },
    )

    # First STOCK_OUT of 4 -> 201 Created, stock becomes 6
    key1 = str(uuid4())
    first = await client.post(
        "/api/v1/transactions",
        headers=_auth(req),
        json={
            "idempotency_key": key1,
            "item_id": item["id"],
            "transaction_type": "STOCK_OUT",
            "quantity": 4,
            "notes": "Offline take-out #1",
        },
    )
    assert first.status_code == 201
    assert first.json()["remaining_stock"] == 6

    # Duplicate replay with same idempotency_key -> 200 OK, original transaction returned, NO double deduction
    replay = await client.post(
        "/api/v1/transactions",
        headers=_auth(req),
        json={
            "idempotency_key": key1,
            "item_id": item["id"],
            "transaction_type": "STOCK_OUT",
            "quantity": 4,
            "notes": "Offline take-out #1",
        },
    )
    assert replay.status_code == 200
    assert replay.json()["id"] == first.json()["id"]
    assert replay.json()["remaining_stock"] == 6

    # Batch sync containing: 1 duplicate replay, 1 valid new take-out (-2), 1 overdraw (-99)
    key2 = str(uuid4())
    key3 = str(uuid4())
    sync_res = await client.post(
        "/api/v1/transactions/sync",
        headers=_auth(req),
        json={
            "transactions": [
                {
                    "idempotency_key": key1,
                    "item_id": item["id"],
                    "transaction_type": "STOCK_OUT",
                    "quantity": 4,
                },
                {
                    "idempotency_key": key2,
                    "item_id": item["id"],
                    "transaction_type": "STOCK_OUT",
                    "quantity": 2,
                    "notes": "Offline take-out #2",
                },
                {
                    "idempotency_key": key3,
                    "item_id": item["id"],
                    "transaction_type": "STOCK_OUT",
                    "quantity": 99,
                    "notes": "Too much",
                },
            ]
        },
    )
    assert sync_res.status_code == 200
    body = sync_res.json()
    assert body["replayed_count"] == 1
    assert body["created_count"] == 1
    assert body["rejected_count"] == 1
    assert [r["status"] for r in body["results"]] == ["replayed", "created", "rejected"]
    assert "4" in body["results"][2]["error"]

    live_item = (await client.get(f"/api/v1/items/{item['id']}", headers=_auth(req))).json()
    assert live_item["current_stock"] == 4


# ---------------------------------------------------------------------------
# 4. Alembic Full Migration Chain Verification
# ---------------------------------------------------------------------------


def test_alembic_upgrade_head_from_empty_database(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_file = tmp_path / "alembic_test.db"
    sync_url = f"sqlite+pysqlite:///{db_file.as_posix()}"
    monkeypatch.setenv("DATABASE_URL", sync_url)
    monkeypatch.setenv("JWT_SECRET", "test-secret-key-for-inventory-system-at-least-32-chars")
    get_settings.cache_clear()

    backend_dir = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "migrations"))

    command.upgrade(cfg, "head")

    eng = create_engine(sync_url)
    inspector = inspect(eng)
    tables = set(inspector.get_table_names())
    assert {"users", "items", "stock_transactions", "alembic_version"} == tables
    assert {"id", "full_name", "email", "hashed_password", "role", "is_active", "created_at"} == {
        c["name"] for c in inspector.get_columns("users")
    }
    assert {
        "id",
        "sku",
        "barcode",
        "name",
        "category",
        "unit",
        "current_stock",
        "reorder_level",
        "updated_at",
    } == {c["name"] for c in inspector.get_columns("items")}
    assert {
        "id",
        "idempotency_key",
        "item_id",
        "user_id",
        "transaction_type",
        "stock_source",
        "quantity",
        "previous_stock",
        "remaining_stock",
        "notes",
        "created_at",
    } == {c["name"] for c in inspector.get_columns("stock_transactions")}
    eng.dispose()
    get_settings.cache_clear()


def test_alembic_migration_removes_legacy_demo_users_and_preserves_real_users(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    db_file = tmp_path / "demo_cleanup_test.db"
    sync_url = f"sqlite+pysqlite:///{db_file.as_posix()}"
    monkeypatch.setenv("DATABASE_URL", sync_url)
    monkeypatch.setenv("JWT_SECRET", "test-secret-key-for-inventory-system-at-least-32-chars")
    get_settings.cache_clear()

    backend_dir = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "migrations"))

    # Upgrade to the revision right before demo cleanup and insert legacy demo rows + a real admin.
    command.upgrade(cfg, "7e3c1a8d5f20")
    eng = create_engine(sync_url)
    with eng.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO users (id, full_name, email, hashed_password, role, is_active, created_at) "
                "VALUES "
                "('u-demo-admin', 'System Administrator', 'admin@example.org', 'hash', 'ADMIN', 1, CURRENT_TIMESTAMP), "
                "('u-demo-mgr', 'Store Manager', 'manager@example.org', 'hash', 'STORE_MANAGER', 1, CURRENT_TIMESTAMP), "
                "('u-demo-req', 'Store Requestor', 'requestor@example.org', 'hash', 'REQUESTOR', 1, CURRENT_TIMESTAMP), "
                "('u-real-admin', 'Real Superuser', 'real.admin@company.org', 'hash', 'ADMIN', 1, CURRENT_TIMESTAMP)"
            )
        )
        conn.execute(
            text(
                "INSERT INTO items (id, sku, barcode, name, category, unit, current_stock, reorder_level, updated_at) "
                "VALUES "
                "('i-demo', 'MED-GLV-M', '6001000000012', 'Nitrile Gloves', 'Medical', 'boxes', 10, 5, CURRENT_TIMESTAMP)"
            )
        )
        conn.execute(
            text(
                "INSERT INTO stock_transactions "
                "(id, idempotency_key, item_id, user_id, transaction_type, stock_source, quantity, previous_stock, remaining_stock, notes, created_at) "
                "VALUES "
                "('tx-demo', 'idem-demo-1', 'i-demo', 'u-demo-mgr', 'STOCK_IN', 'purchased', 10, 0, 10, 'Initial store opening stock', CURRENT_TIMESTAMP)"
            )
        )

    command.upgrade(cfg, "head")

    with eng.connect() as conn:
        emails = [row[0] for row in conn.execute(text("SELECT email FROM users ORDER BY email"))]
        item_count = conn.execute(text("SELECT COUNT(*) FROM items")).scalar_one()
        tx_count = conn.execute(text("SELECT COUNT(*) FROM stock_transactions")).scalar_one()

    assert emails == ["real.admin@company.org"]
    assert item_count == 0
    assert tx_count == 0

    eng.dispose()
    get_settings.cache_clear()


@pytest.mark.asyncio
async def test_cli_create_superuser_provisions_admin_and_blocks_duplicates(client: AsyncClient):
    created = await create_superuser(
        email="  Super.Admin@Company.org ",
        full_name="Super Admin",
        password="StrongPassword123!",
    )
    assert created.email == "super.admin@company.org"
    assert created.role.value == "ADMIN"
    assert created.is_active is True

    login = await client.post(
        "/api/v1/auth/login",
        json={"email": "super.admin@company.org", "password": "StrongPassword123!"},
    )
    assert login.status_code == 200
    assert login.json()["user"]["role"] == "ADMIN"

    with pytest.raises(ValueError, match="already exists"):
        await create_superuser(
            email="super.admin@company.org",
            full_name="Duplicate Admin",
            password="StrongPassword123!",
        )

    with pytest.raises(ValueError, match="at least 8 characters"):
        await create_superuser(
            email="short@company.org",
            full_name="Short Pass",
            password="short",
        )


@pytest.mark.asyncio
async def test_cli_superuser_update_existing_reset_password_and_list_users(client: AsyncClient):
    created = await create_superuser(
        email="ops.admin@company.org",
        full_name="Ops Admin",
        password="InitialPassword123!",
    )
    assert created.role == UserRole.ADMIN

    # Upsert via --update-existing updates name, password, and role/active state.
    updated = await create_superuser(
        email="ops.admin@company.org",
        full_name="Ops Administrator",
        password="RotatedPassword123!",
        update_existing=True,
    )
    assert updated.id == created.id
    assert updated.full_name == "Ops Administrator"

    old_login = await client.post(
        "/api/v1/auth/login",
        json={"email": "ops.admin@company.org", "password": "InitialPassword123!"},
    )
    assert old_login.status_code == 401

    new_login = await client.post(
        "/api/v1/auth/login",
        json={"email": "ops.admin@company.org", "password": "RotatedPassword123!"},
    )
    assert new_login.status_code == 200

    # reset_user_password updates credentials and can promote/reactivate an account.
    recovered = await reset_user_password(
        email="ops.admin@company.org",
        password="RecoveredPassword123!",
        activate=True,
        promote_admin=True,
    )
    assert recovered.is_active is True
    assert recovered.role == UserRole.ADMIN

    recovered_login = await client.post(
        "/api/v1/auth/login",
        json={"email": "ops.admin@company.org", "password": "RecoveredPassword123!"},
    )
    assert recovered_login.status_code == 200

    users = await list_users()
    assert any(u.email == "ops.admin@company.org" for u in users)

    with pytest.raises(ValueError, match="No account found"):
        await reset_user_password(
            email="missing@company.org",
            password="ValidPassword123!",
        )


def test_stock_source_enum_uses_lowercase_values_matching_alembic_migration(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # ORM enum must emit lowercase values matching PostgreSQL migration 7e3c1a8d5f20.
    col = StockTransaction.__table__.c.stock_source
    assert list(col.type.enums) == ["purchased", "donated"]

    db_file = tmp_path / "enum_roundtrip.db"
    sync_url = f"sqlite+pysqlite:///{db_file.as_posix()}"
    monkeypatch.setenv("DATABASE_URL", sync_url)
    monkeypatch.setenv("JWT_SECRET", "test-secret-key-for-inventory-system-at-least-32-chars")
    get_settings.cache_clear()

    backend_dir = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "migrations"))
    command.upgrade(cfg, "head")

    eng = create_engine(sync_url)
    with eng.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO users (id, full_name, email, hashed_password, role, is_active, created_at) "
                "VALUES ('u-1', 'Store Manager', 'mgr@org.test', 'hash', 'STORE_MANAGER', 1, CURRENT_TIMESTAMP)"
            )
        )
        conn.execute(
            text(
                "INSERT INTO items (id, sku, barcode, name, category, unit, current_stock, reorder_level, updated_at) "
                "VALUES ('i-1', 'SKU-ENUM', NULL, 'Gauze', 'Medical', 'pcs', 5, 2, CURRENT_TIMESTAMP)"
            )
        )
        conn.execute(
            text(
                "INSERT INTO stock_transactions "
                "(id, idempotency_key, item_id, user_id, transaction_type, stock_source, quantity, previous_stock, remaining_stock, notes, created_at) "
                "VALUES ('tx-1', '11111111-1111-4111-8111-111111111111', 'i-1', 'u-1', 'STOCK_IN', 'purchased', 5, 0, 5, NULL, CURRENT_TIMESTAMP)"
            )
        )

    from sqlalchemy.orm import Session

    with Session(eng) as session:
        tx = session.get(StockTransaction, "tx-1")
        assert tx is not None
        assert tx.stock_source == StockSource.PURCHASED

    eng.dispose()
    get_settings.cache_clear()


def test_async_database_url_normalizes_neon_and_pgbouncer_query_params():
    neon_url = (
        "postgresql://user:pass@ep-demo-pooler.us-east-2.aws.neon.tech/neondb"
        "?sslmode=require&channel_binding=require"
    )
    assert to_async_database_url(neon_url) == (
        "postgresql+asyncpg://user:pass@ep-demo-pooler.us-east-2.aws.neon.tech/neondb?ssl=require"
    )

    supa_url = "postgresql://user:pass@db.example.supabase.co:6543/postgres?pgbouncer=true&sslmode=require"
    assert to_async_database_url(supa_url) == (
        "postgresql+asyncpg://user:pass@db.example.supabase.co:6543/postgres?ssl=require"
    )
