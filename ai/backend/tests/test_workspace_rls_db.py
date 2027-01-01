"""PostgreSQL RLS and cross-workspace reference tests for migrations 009 and 010.

These tests need a disposable PostgreSQL server (AIRE_TEST_DATABASE_URL). Each
test creates and drops its own temporary database. Never point the variable at
production. See tests/test_workspace_relational_integrity_db.py for details.
"""

import os
import uuid

import pytest

if not os.environ.get("AIRE_TEST_DATABASE_URL", "").strip():
    _message = "AIRE_TEST_DATABASE_URL is not set; skipping PostgreSQL integrity tests."
    if os.environ.get("AIRE_REQUIRE_DB_TESTS") == "1":
        raise RuntimeError(f"AIRE_REQUIRE_DB_TESTS=1 but {_message}")
    pytest.skip(_message, allow_module_level=True)

if os.environ.get("AIRE_REQUIRE_DB_TESTS") == "1":
    import psycopg2  # noqa: E402
else:
    psycopg2 = pytest.importorskip("psycopg2")
from psycopg2 import errors as pg_errors  # noqa: E402

from integrity_db_helpers import (  # noqa: E402
    _count,
    _execute,
    _insert,
    _user,
    admin_connection,  # noqa: F401 - pytest fixture
    integrity_db,  # noqa: F401 - pytest fixture
)
from integrity_db_specs import CROSS_INSERTS, TASK_NEW_FK  # noqa: E402

WORKSPACE_TABLES = (
    "integrations",
    "workflows",
    "workflow_execution_logs",
    "incidents",
)


def _seed_workspace_data(conn):
    member_a, owner_b, admin_b, outsider = _user(conn), _user(conn), _user(conn), _user(conn)
    ids = {
        "member_a": member_a,
        "owner_b": owner_b,
        "admin_b": admin_b,
        "outsider": outsider,
        "ws_a": uuid.uuid4(),
        "ws_b": uuid.uuid4(),
    }
    _insert(conn, "workspaces", id=ids["ws_a"], name="Workspace A", slug=f"ws-{ids['ws_a']}",
            created_by=member_a)
    _insert(conn, "workspaces", id=ids["ws_b"], name="Workspace B", slug=f"ws-{ids['ws_b']}",
            created_by=owner_b)
    _insert(conn, "workspace_memberships", workspace_id=ids["ws_a"], user_id=member_a, role="member")
    _insert(conn, "workspace_memberships", workspace_id=ids["ws_b"], user_id=owner_b, role="owner")
    _insert(conn, "workspace_memberships", workspace_id=ids["ws_b"], user_id=admin_b, role="admin")

    for key in ("a", "b"):
        ws = ids[f"ws_{key}"]
        creator = member_a if key == "a" else owner_b
        ids[f"biz_{key}"] = uuid.uuid4()
        _insert(conn, "businesses", id=ids[f"biz_{key}"], workspace_id=ws, name=f"Business {key}",
                industry="Software", business_type="SaaS")
        ids[f"proj_{key}"] = uuid.uuid4()
        _insert(conn, "projects", id=ids[f"proj_{key}"], workspace_id=ws, name=f"Project {key}",
                created_by=creator)
        ids[f"task_{key}"] = uuid.uuid4()
        _insert(conn, "tasks", id=ids[f"task_{key}"], workspace_id=ws, project_id=ids[f"proj_{key}"],
                title=f"Task {key}", created_by=creator)
        ids[f"int_{key}"] = uuid.uuid4()
        _insert(conn, "integrations", id=ids[f"int_{key}"], workspace_id=ws, business_id=ids[f"biz_{key}"],
                name=f"Integration {key}", integration_type="api", base_url="https://example.com")
        ids[f"wf_{key}"] = uuid.uuid4()
        _insert(conn, "workflows", id=ids[f"wf_{key}"], workspace_id=ws, business_id=ids[f"biz_{key}"],
                name=f"Workflow {key}", trigger_type="manual")
        ids[f"log_{key}"] = uuid.uuid4()
        _insert(conn, "workflow_execution_logs", id=ids[f"log_{key}"], workspace_id=ws,
                workflow_id=ids[f"wf_{key}"], status="succeeded")
        ids[f"inc_{key}"] = uuid.uuid4()
        _insert(conn, "incidents", id=ids[f"inc_{key}"], workspace_id=ws, integration_id=ids[f"int_{key}"],
                incident_type="api_failure", error_detail="Detail", diagnosis="Diagnosis",
                risk_level="LOW", recommended_action="Retry", status="open")

    _execute(conn, "grant usage on schema public to authenticated")
    _execute(conn, "grant select, insert, update, delete on all tables in schema public to authenticated")
    return ids


def _as_authenticated(conn, user_id, query, params=None, fetch=False):
    """Run one statement as the authenticated role with RLS enforced, then roll back."""
    try:
        with conn.cursor() as cur:
            cur.execute("set local role authenticated")
            cur.execute("select set_config('request.jwt.claim.sub', %s, true)", (str(user_id),))
            cur.execute(query, params)
            result = cur.fetchall() if fetch else cur.rowcount
        conn.rollback()
        return result
    except Exception:
        conn.rollback()
        raise


def _insert_workspace_row_as(conn, table, actor_id, ids):
    if table == "integrations":
        return _as_authenticated(
            conn, actor_id,
            "insert into public.integrations (workspace_id, business_id, name, integration_type, base_url) "
            "values (%s, %s, 'Denied', 'api', 'https://example.com')",
            (ids["ws_a"], ids["biz_a"]))
    if table == "workflows":
        return _as_authenticated(
            conn, actor_id,
            "insert into public.workflows (workspace_id, business_id, name, trigger_type) "
            "values (%s, %s, 'Denied', 'manual')",
            (ids["ws_a"], ids["biz_a"]))
    if table == "workflow_execution_logs":
        return _as_authenticated(
            conn, actor_id,
            "insert into public.workflow_execution_logs (workspace_id, workflow_id, status) "
            "values (%s, %s, 'succeeded')",
            (ids["ws_a"], ids["wf_a"]))
    return _as_authenticated(
        conn, actor_id,
        "insert into public.incidents (workspace_id, integration_id, incident_type, error_detail, "
        "diagnosis, risk_level, recommended_action, status) "
        "values (%s, %s, 'api_failure', 'Detail', 'Diagnosis', 'LOW', 'Retry', 'open')",
        (ids["ws_a"], ids["int_a"]))


@pytest.mark.parametrize("table", WORKSPACE_TABLES)
def test_member_can_read_own_workspace_rows(integrity_db, table):
    ids = _seed_workspace_data(integrity_db)
    rows = _as_authenticated(
        integrity_db, ids["member_a"],
        f"select id from public.{table} where workspace_id = %s", (ids["ws_a"],), fetch=True)
    assert len(rows) == 1


@pytest.mark.parametrize("table", WORKSPACE_TABLES)
def test_non_member_cannot_read_or_change_workspace_rows(integrity_db, table):
    ids = _seed_workspace_data(integrity_db)
    assert _as_authenticated(
        integrity_db, ids["outsider"],
        f"select id from public.{table} where workspace_id = %s", (ids["ws_a"],), fetch=True) == []
    assert _as_authenticated(
        integrity_db, ids["outsider"],
        f"update public.{table} set workspace_id = workspace_id where workspace_id = %s",
        (ids["ws_a"],)) == 0
    assert _as_authenticated(
        integrity_db, ids["outsider"],
        f"delete from public.{table} where workspace_id = %s", (ids["ws_a"],)) == 0
    with pytest.raises(pg_errors.InsufficientPrivilege):
        _insert_workspace_row_as(integrity_db, table, ids["outsider"], ids)
    assert _count(
        integrity_db, f"select count(*) from public.{table} where workspace_id = %s", (ids["ws_a"],)
    ) == 1


@pytest.mark.parametrize("actor_key", ["owner_b", "admin_b"])
@pytest.mark.parametrize("table", WORKSPACE_TABLES)
def test_other_workspace_owner_or_admin_cannot_access_rows(integrity_db, actor_key, table):
    ids = _seed_workspace_data(integrity_db)
    actor = ids[actor_key]
    assert _as_authenticated(
        integrity_db, actor,
        f"select id from public.{table} where workspace_id = %s", (ids["ws_a"],), fetch=True) == []
    assert _as_authenticated(
        integrity_db, actor,
        f"update public.{table} set workspace_id = workspace_id where workspace_id = %s",
        (ids["ws_a"],)) == 0
    assert _as_authenticated(
        integrity_db, actor,
        f"delete from public.{table} where workspace_id = %s", (ids["ws_a"],)) == 0
    with pytest.raises(pg_errors.InsufficientPrivilege):
        _insert_workspace_row_as(integrity_db, table, actor, ids)
    assert _count(
        integrity_db, f"select count(*) from public.{table} where workspace_id = %s", (ids["ws_a"],)
    ) == 1


@pytest.mark.parametrize("key", sorted(CROSS_INSERTS))
def test_member_cannot_insert_cross_workspace_child_reference(integrity_db, key):
    insert_sql, parent_key, constraint_name = CROSS_INSERTS[key]
    ids = _seed_workspace_data(integrity_db)
    with pytest.raises(pg_errors.ForeignKeyViolation) as excinfo:
        _as_authenticated(
            integrity_db, ids["member_a"], insert_sql, (ids["ws_a"], ids[parent_key]))
    assert constraint_name in str(excinfo.value)


@pytest.mark.parametrize("table", ["projects", "tasks"])
def test_non_member_and_other_workspace_manager_cannot_read_projects_or_tasks(integrity_db, table):
    ids = _seed_workspace_data(integrity_db)
    for actor in (ids["outsider"], ids["owner_b"], ids["admin_b"]):
        assert _as_authenticated(
            integrity_db, actor,
            f"select id from public.{table} where workspace_id = %s", (ids["ws_a"],), fetch=True) == []
        assert _as_authenticated(
            integrity_db, actor,
            f"update public.{table} set workspace_id = workspace_id where workspace_id = %s",
            (ids["ws_a"],)) == 0
        assert _as_authenticated(
            integrity_db, actor,
            f"delete from public.{table} where workspace_id = %s", (ids["ws_a"],)) == 0


def test_member_cannot_insert_task_with_project_from_another_workspace(integrity_db):
    ids = _seed_workspace_data(integrity_db)
    with pytest.raises(pg_errors.InsufficientPrivilege):
        _as_authenticated(
            integrity_db, ids["member_a"],
            "insert into public.tasks (workspace_id, project_id, title, created_by) "
            "values (%s, %s, 'Cross task', %s)",
            (ids["ws_a"], ids["proj_b"], ids["member_a"]))
    assert _count(
        integrity_db, "select count(*) from public.tasks where workspace_id = %s", (ids["ws_a"],)
    ) == 1


def test_task_insert_with_cross_workspace_project_is_blocked_at_database_level(integrity_db):
    ids = _seed_workspace_data(integrity_db)
    # Service-role operations bypass RLS, so the composite foreign key must hold there too.
    error = None
    try:
        _execute(
            integrity_db,
            "insert into public.tasks (workspace_id, project_id, title, created_by) "
            "values (%s, %s, 'Cross task', %s)",
            (ids["ws_a"], ids["proj_b"], ids["member_a"]),
        )
    except Exception as exc:  # noqa: BLE001 - callers assert on the driver error
        integrity_db.rollback()
        error = exc
    assert isinstance(error, pg_errors.ForeignKeyViolation), repr(error)
    assert TASK_NEW_FK in str(error)
