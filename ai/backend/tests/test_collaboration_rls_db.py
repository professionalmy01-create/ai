"""PostgreSQL regression tests for task collaboration RLS policies (migration 008).

These tests need a disposable PostgreSQL server (AIRE_TEST_DATABASE_URL). Each
test creates and drops its own temporary database. Never point the variable at
production. See tests/test_workspace_relational_integrity_db.py for details.
"""

import os
import uuid

import pytest

if not os.environ.get("AIRE_TEST_DATABASE_URL", "").strip():
    pytest.skip("AIRE_TEST_DATABASE_URL is not set; skipping PostgreSQL integrity tests.", allow_module_level=True)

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
from integrity_db_specs import COLLAB_TABLES  # noqa: E402


def _seed_collaboration(conn):
    ws = uuid.uuid4()
    owner, admin, author, other = _user(conn), _user(conn), _user(conn), _user(conn)
    _insert(conn, "workspaces", id=ws, name="Collab workspace", slug=f"ws-{ws}", created_by=owner)
    for user_id, role in ((owner, "owner"), (admin, "admin"), (author, "member"), (other, "member")):
        _insert(conn, "workspace_memberships", workspace_id=ws, user_id=user_id, role=role)
    project_id, task_id = uuid.uuid4(), uuid.uuid4()
    _insert(conn, "projects", id=project_id, workspace_id=ws, name="Project", created_by=owner)
    _insert(conn, "tasks", id=task_id, workspace_id=ws, project_id=project_id, title="Task", created_by=owner)
    comments, checklist = [], []
    for index in range(2):
        comment_id, item_id = uuid.uuid4(), uuid.uuid4()
        _insert(conn, "task_comments", id=comment_id, workspace_id=ws, task_id=task_id,
                author_id=author, body=f"Comment {index}")
        _insert(conn, "task_checklist_items", id=item_id, workspace_id=ws, task_id=task_id,
                title=f"Item {index}", position=index, created_by=author)
        comments.append(comment_id)
        checklist.append(item_id)
    _execute(conn, "grant usage on schema public to authenticated")
    _execute(conn, "grant select, insert, update, delete on all tables in schema public to authenticated")
    return {
        "workspace_id": ws, "owner": owner, "admin": admin, "author": author, "other": other,
        "project": project_id, "task": task_id, "comments": comments, "checklist": checklist,
    }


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


@pytest.mark.parametrize("table, seed_key, column", COLLAB_TABLES)
def test_other_member_cannot_update_or_delete_items(integrity_db, table, seed_key, column):
    seed = _seed_collaboration(integrity_db)
    for item_id in seed[seed_key]:
        updated = _as_authenticated(
            integrity_db, seed["other"],
            f"update public.{table} set {column} = 'Changed' where id = %s", (item_id,))
        assert updated == 0
        deleted = _as_authenticated(
            integrity_db, seed["other"], f"delete from public.{table} where id = %s", (item_id,))
        assert deleted == 0
    remaining = _count(integrity_db, f"select count(*) from public.{table} where task_id = %s", (seed["task"],))
    assert remaining == 2
    visible = _as_authenticated(
        integrity_db, seed["other"],
        f"select id from public.{table} where task_id = %s", (seed["task"],), fetch=True)
    assert len(visible) == 2


def test_member_cannot_insert_comment_for_another_author(integrity_db):
    seed = _seed_collaboration(integrity_db)
    with pytest.raises(pg_errors.InsufficientPrivilege) as excinfo:
        _as_authenticated(
            integrity_db, seed["other"],
            "insert into public.task_comments (workspace_id, task_id, author_id, body) values (%s, %s, %s, 'Spoofed')",
            (seed["workspace_id"], seed["task"], seed["author"]))
    assert "row-level security" in str(excinfo.value)


def test_member_cannot_insert_checklist_item_for_another_creator(integrity_db):
    seed = _seed_collaboration(integrity_db)
    with pytest.raises(pg_errors.InsufficientPrivilege) as excinfo:
        _as_authenticated(
            integrity_db, seed["other"],
            "insert into public.task_checklist_items (workspace_id, task_id, title, position, created_by) "
            "values (%s, %s, 'Spoofed', 99, %s)",
            (seed["workspace_id"], seed["task"], seed["author"]))
    assert "row-level security" in str(excinfo.value)


@pytest.mark.parametrize("table, seed_key, column", COLLAB_TABLES)
def test_author_can_update_and_delete_own_items(integrity_db, table, seed_key, column):
    seed = _seed_collaboration(integrity_db)
    for item_id in seed[seed_key]:
        updated = _as_authenticated(
            integrity_db, seed["author"],
            f"update public.{table} set {column} = 'Changed by author' where id = %s", (item_id,))
        assert updated == 1
        deleted = _as_authenticated(
            integrity_db, seed["author"], f"delete from public.{table} where id = %s", (item_id,))
        assert deleted == 1


@pytest.mark.parametrize("manager_key", ["admin", "owner"])
@pytest.mark.parametrize("table, seed_key, column", COLLAB_TABLES)
def test_admin_and_owner_can_manage_author_items(integrity_db, manager_key, table, seed_key, column):
    seed = _seed_collaboration(integrity_db)
    for item_id in seed[seed_key]:
        updated = _as_authenticated(
            integrity_db, seed[manager_key],
            f"update public.{table} set {column} = 'Changed by manager' where id = %s", (item_id,))
        assert updated == 1
        deleted = _as_authenticated(
            integrity_db, seed[manager_key], f"delete from public.{table} where id = %s", (item_id,))
        assert deleted == 1
