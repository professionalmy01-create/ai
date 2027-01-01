"""Shared helpers for the PostgreSQL integrity regression tests."""

import os
import uuid
from contextlib import contextmanager
from pathlib import Path

import pytest

TEST_DATABASE_URL = os.environ.get("AIRE_TEST_DATABASE_URL", "").strip()
REQUIRE_DB_TESTS = os.environ.get("AIRE_REQUIRE_DB_TESTS") == "1"

if not TEST_DATABASE_URL:
    _message = "AIRE_TEST_DATABASE_URL is not set; skipping PostgreSQL integrity tests."
    if REQUIRE_DB_TESTS:
        raise RuntimeError(f"AIRE_REQUIRE_DB_TESTS=1 but {_message}")
    pytest.skip(_message, allow_module_level=True)

if REQUIRE_DB_TESTS:
    import psycopg2  # noqa: E402
else:
    psycopg2 = pytest.importorskip("psycopg2")
from psycopg2 import errors as pg_errors, sql  # noqa: E402
from psycopg2.extras import register_uuid  # noqa: E402

register_uuid()

MIGRATIONS_DIR = Path(__file__).resolve().parents[2] / "supabase" / "migrations"

AUTH_STUB_SQL = """
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN NOINHERIT; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN NOINHERIT; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS; END IF;
END
$$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (
    id uuid PRIMARY KEY,
    email text,
    raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
GRANT USAGE ON SCHEMA auth TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated, anon, service_role;
"""

def _migration_files():
    return sorted(MIGRATIONS_DIR.glob("*.sql"), key=lambda p: int(p.name.split("_", 1)[0]))


def _run_sql(conn, statement, params=None):
    with conn.cursor() as cur:
        cur.execute(statement, params)
        rowcount = cur.rowcount
    conn.commit()
    return rowcount


def _apply_migration(conn, number):
    path = next(p for p in _migration_files() if int(p.name.split("_", 1)[0]) == number)
    with conn.cursor() as cur:
        cur.execute(path.read_text(encoding="utf-8"))
    conn.commit()


@contextmanager
def _temporary_database(admin_connection, upto=10):
    name = f"aire_test_{uuid.uuid4().hex[:12]}"
    dsn = psycopg2.extensions.parse_dsn(TEST_DATABASE_URL)
    dsn["dbname"] = name
    with admin_connection.cursor() as cur:
        cur.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
    conn = None
    try:
        conn = psycopg2.connect(**dsn)
        _run_sql(conn, AUTH_STUB_SQL)
        for path in _migration_files():
            if int(path.name.split("_", 1)[0]) <= upto:
                with conn.cursor() as cur:
                    cur.execute(path.read_text(encoding="utf-8"))
                conn.commit()
        yield conn
    finally:
        if conn is not None:
            conn.close()
        with admin_connection.cursor() as cur:
            cur.execute(
                "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                "WHERE datname = %s AND pid <> pg_backend_pid()",
                (name,),
            )
            cur.execute(sql.SQL("DROP DATABASE IF EXISTS {}").format(sql.Identifier(name)))


@pytest.fixture(scope="module")
def admin_connection():
    conn = psycopg2.connect(TEST_DATABASE_URL)
    conn.autocommit = True
    try:
        yield conn
    finally:
        conn.close()


@pytest.fixture(scope="module")
def integrity_db(admin_connection):
    with _temporary_database(admin_connection, upto=10) as conn:
        yield conn


def _execute(conn, query, params=None):
    return _run_sql(conn, query, params)


def _fetchall(conn, query, params=None):
    with conn.cursor() as cur:
        cur.execute(query, params)
        return cur.fetchall()


def _count(conn, query, params=None):
    rows = _fetchall(conn, query, params)
    return rows[0][0] if rows else 0


def _execute_expect_error(conn, query, params=None):
    try:
        with conn.cursor() as cur:
            cur.execute(query, params)
        conn.commit()
    except Exception as exc:  # noqa: BLE001 - callers assert on the driver error
        conn.rollback()
        return exc
    raise AssertionError("Expected the database to reject this statement.")


def _insert(conn, table, **values):
    columns = list(values)
    placeholders = ", ".join(["%s"] * len(columns))
    return _execute(
        conn,
        f"insert into public.{table} ({', '.join(columns)}) values ({placeholders})",
        tuple(values.values()),
    )


def _foreign_keys(conn):
    rows = _fetchall(
        conn,
        """
        SELECT c.conname, c.conrelid::regclass::text, pg_get_constraintdef(c.oid)
        FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE c.contype = 'f' AND n.nspname = 'public' ORDER BY c.conname
        """,
    )
    return {name: {"table": table, "definition": definition} for name, table, definition in rows}


def _user(conn):
    user_id = uuid.uuid4()
    _execute(conn, "insert into auth.users (id, email) values (%s, %s)", (user_id, f"{user_id}@example.com"))
    return user_id


def _seed_two_workspaces(conn, suffix=""):
    owner = _user(conn)
    ids = {"owner": owner, "ws_a": uuid.uuid4(), "ws_b": uuid.uuid4()}
    for key in ("a", "b"):
        ws = ids[f"ws_{key}"]
        _insert(conn, "workspaces", id=ws, name=f"Workspace {key} {suffix}", slug=f"ws-{ws}", created_by=owner)
        ids[f"biz_{key}"] = uuid.uuid4()
        _insert(conn, "businesses", id=ids[f"biz_{key}"], workspace_id=ws, name="Business",
                industry="Software", business_type="SaaS")
        ids[f"proj_{key}"] = uuid.uuid4()
        _insert(conn, "projects", id=ids[f"proj_{key}"], workspace_id=ws, name="Project", created_by=owner)
        ids[f"task_{key}"] = uuid.uuid4()
        _insert(conn, "tasks", id=ids[f"task_{key}"], workspace_id=ws, project_id=ids[f"proj_{key}"],
                title="Task", created_by=owner)
        ids[f"int_{key}"] = uuid.uuid4()
        _insert(conn, "integrations", id=ids[f"int_{key}"], workspace_id=ws, business_id=ids[f"biz_{key}"],
                name="Integration", integration_type="api", base_url="https://example.com")
        ids[f"wf_{key}"] = uuid.uuid4()
        _insert(conn, "workflows", id=ids[f"wf_{key}"], workspace_id=ws, business_id=ids[f"biz_{key}"],
                name="Workflow", trigger_type="manual")
        ids[f"log_{key}"] = uuid.uuid4()
        _insert(conn, "workflow_execution_logs", id=ids[f"log_{key}"], workspace_id=ws,
                workflow_id=ids[f"wf_{key}"], status="succeeded")
        ids[f"inc_{key}"] = uuid.uuid4()
        _insert(conn, "incidents", id=ids[f"inc_{key}"], workspace_id=ws, integration_id=ids[f"int_{key}"],
                incident_type="api_failure", error_detail="Detail", diagnosis="Diagnosis",
                risk_level="LOW", recommended_action="Retry", status="open")
    return ids
