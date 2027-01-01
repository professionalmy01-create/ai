"""Shared fixtures: local-store isolation, fake Supabase admin client, and auth stubs."""

import copy

import pytest
from fastapi import HTTPException, status
from fastapi.testclient import TestClient

from app.api import businesses as businesses_api
from app.api import deps
from app.api import projects as projects_api
from app.api import workspaces as workspaces_api
from app.core import database
from app.main import app
from fake_supabase import FakeSupabaseClient


def _local_store_names():
    names = []
    for name in dir(deps):
        if not name.startswith("_LOCAL_"):
            continue
        value = getattr(deps, name)
        if isinstance(value, (dict, list)):
            names.append(name)
    return tuple(names)


@pytest.fixture(autouse=True)
def restore_local_stores():
    names = _local_store_names()
    saved = {name: copy.deepcopy(getattr(deps, name)) for name in names}
    for name in names:
        getattr(deps, name).clear()
    try:
        yield
    finally:
        for name, value in saved.items():
            store = getattr(deps, name)
            store.clear()
            if isinstance(store, dict):
                store.update(value)
            else:
                store.extend(value)


@pytest.fixture()
def fake_db(monkeypatch):
    db = FakeSupabaseClient()
    monkeypatch.setattr(database, "get_supabase_admin", lambda: db)
    monkeypatch.setattr(workspaces_api, "get_supabase_admin", lambda: db)
    monkeypatch.setattr(businesses_api, "get_supabase_admin", lambda: db)
    monkeypatch.setattr(projects_api, "get_supabase_admin", lambda: db)
    return db


@pytest.fixture()
def auth_users():
    return {
        "member-a": {
            "id": "user-member-a",
            "email": "member-a@example.com",
            "user_metadata": {"full_name": "Member A"},
        },
        "other-member-a": {
            "id": "user-other-a",
            "email": "other-a@example.com",
            "user_metadata": {"full_name": "Other A"},
        },
        "admin-a": {
            "id": "user-admin-a",
            "email": "admin-a@example.com",
            "user_metadata": {"full_name": "Admin A"},
        },
        "owner-a": {
            "id": "user-owner-a",
            "email": "owner-a@example.com",
            "user_metadata": {"full_name": "Owner A"},
        },
        "owner-b": {
            "id": "user-owner-b",
            "email": "owner-b@example.com",
            "user_metadata": {"full_name": "Owner B"},
        },
        "admin-b": {
            "id": "user-admin-b",
            "email": "admin-b@example.com",
            "user_metadata": {"full_name": "Admin B"},
        },
        "outsider": {
            "id": "user-outsider",
            "email": "outsider@example.com",
            "user_metadata": {"full_name": "Outsider"},
        },
    }


@pytest.fixture()
def api_client(monkeypatch, auth_users, fake_db):
    def _verify_supabase_access_token(token):
        user = auth_users.get(token)
        if user is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired authentication credentials.",
                headers={"WWW-Authenticate": "Bearer"},
            )
        return user

    monkeypatch.setattr(deps, "verify_supabase_access_token", _verify_supabase_access_token)
    return TestClient(app)
