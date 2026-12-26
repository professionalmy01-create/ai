"""PostgreSQL regression tests for migration 009 (workspace-consistent keys).

These tests need a disposable PostgreSQL server. Point AIRE_TEST_DATABASE_URL at
a local or throwaway database owned by a superuser. Each test creates and drops
its own temporary database. Never point this variable at production.

    pip install -r requirements-dev.txt
    AIRE_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres pytest -v
"""

import os

import pytest

if not os.environ.get("AIRE_TEST_DATABASE_URL", "").strip():
    pytest.skip("AIRE_TEST_DATABASE_URL is not set; skipping PostgreSQL integrity tests.", allow_module_level=True)

psycopg2 = pytest.importorskip("psycopg2")
from psycopg2 import errors as pg_errors  # noqa: E402

from integrity_db_helpers import (  # noqa: E402
    _apply_migration,
    _count,
    _execute,
    _execute_expect_error,
    _foreign_keys,
    _seed_two_workspaces,
    _temporary_database,
    admin_connection,  # noqa: F401 - pytest fixture
    integrity_db,  # noqa: F401 - pytest fixture
)
from integrity_db_specs import (  # noqa: E402
    CROSS_INSERTS,
    MOVE_CASES,
    NEW_FKS,
    OLD_FKS,
    PREFLIGHT_MESSAGES,
)


def test_migration_009_replaces_default_foreign_keys_with_composite_ones(integrity_db):
    foreign_keys = _foreign_keys(integrity_db)
    for name in OLD_FKS:
        assert name not in foreign_keys
    for name, (table, definition_part) in NEW_FKS.items():
        assert name in foreign_keys, f"missing foreign key {name}"
        assert foreign_keys[name]["table"] == table
        assert definition_part in foreign_keys[name]["definition"]


@pytest.mark.parametrize("key", sorted(CROSS_INSERTS))
def test_composite_foreign_key_rejects_cross_workspace_insert(integrity_db, key):
    insert_sql, parent_key, constraint_name = CROSS_INSERTS[key]
    ids = _seed_two_workspaces(integrity_db, suffix=f"insert-{key}")
    error = _execute_expect_error(integrity_db, insert_sql, (ids["ws_a"], ids[parent_key]))
    assert isinstance(error, pg_errors.ForeignKeyViolation), repr(error)
    assert constraint_name in str(error)


@pytest.mark.parametrize("key, constraint_name, prereq_sql, prereq_key, move_sql, row_key", MOVE_CASES)
def test_composite_foreign_key_rejects_moving_row_to_another_workspace(
    integrity_db, key, constraint_name, prereq_sql, prereq_key, move_sql, row_key
):
    ids = _seed_two_workspaces(integrity_db, suffix=f"move-{key}")
    if prereq_sql:
        # Remove dependent rows first so the error comes from the moving row's own key.
        _execute(integrity_db, prereq_sql, (ids[prereq_key],))
    error = _execute_expect_error(integrity_db, move_sql, (ids["ws_b"], ids[row_key]))
    assert isinstance(error, pg_errors.ForeignKeyViolation), repr(error)
    assert constraint_name in str(error)


def test_business_workspace_cannot_move_while_children_exist(integrity_db):
    ids = _seed_two_workspaces(integrity_db, suffix="move-parent")
    error = _execute_expect_error(
        integrity_db,
        "update public.businesses set workspace_id = %s where id = %s",
        (ids["ws_b"], ids["biz_a"]),
    )
    assert isinstance(error, pg_errors.ForeignKeyViolation), repr(error)


def test_cascade_delete_stays_inside_one_workspace(integrity_db):
    ids = _seed_two_workspaces(integrity_db, suffix="cascade")
    _execute(integrity_db, "delete from public.businesses where id = %s", (ids["biz_a"],))
    for table in ("integrations", "workflows", "workflow_execution_logs", "incidents"):
        remaining_a = _count(
            integrity_db, f"select count(*) from public.{table} where workspace_id = %s", (ids["ws_a"],)
        )
        remaining_b = _count(
            integrity_db, f"select count(*) from public.{table} where workspace_id = %s", (ids["ws_b"],)
        )
        assert remaining_a == 0, f"{table} rows in workspace A were not deleted by cascade"
        assert remaining_b == 1, f"{table} rows in workspace B were changed by another workspace's delete"


@pytest.mark.parametrize("key", sorted(CROSS_INSERTS))
def test_migration_009_preflight_blocks_mismatched_rows(admin_connection, key):
    insert_sql, parent_key, _constraint = CROSS_INSERTS[key]
    with _temporary_database(admin_connection, upto=8) as conn:
        ids = _seed_two_workspaces(conn, suffix=f"preflight-{key}")
        _execute(conn, insert_sql, (ids["ws_a"], ids[parent_key]))
        with pytest.raises(pg_errors.RaiseException) as excinfo:
            _apply_migration(conn, 9)
        conn.rollback()
        assert PREFLIGHT_MESSAGES[key] in str(excinfo.value)
        foreign_keys = set(_foreign_keys(conn))
        for old_name in OLD_FKS:
            assert old_name in foreign_keys, f"preflight failure removed {old_name}"
        for new_name in NEW_FKS:
            assert new_name not in foreign_keys, f"preflight failure still added {new_name}"


def test_migration_009_is_not_silently_rerunnable(integrity_db):
    with pytest.raises(pg_errors.Error) as excinfo:
        _apply_migration(integrity_db, 9)
    integrity_db.rollback()
    assert "already exists" in str(excinfo.value)
