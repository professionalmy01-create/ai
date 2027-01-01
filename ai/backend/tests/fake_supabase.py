"""Small in-memory Supabase client double for API tests (no network, no database)."""

from copy import deepcopy
from datetime import datetime, timezone
import uuid


class FakeResponse:
    def __init__(self, data):
        self.data = data


class FakeQuery:
    def __init__(self, client, table):
        self.client = client
        self.table = table
        self.action = "select"
        self.payload = None
        self.filters = []
        self.limit_value = None
        self.order_spec = None

    def select(self, columns="*"):
        return self

    def insert(self, record):
        self.action = "insert"
        self.payload = record
        return self

    def update(self, changes):
        self.action = "update"
        self.payload = changes
        return self

    def delete(self):
        self.action = "delete"
        return self

    def eq(self, column, value):
        self.filters.append((column, "eq", value))
        return self

    def in_(self, column, values):
        self.filters.append((column, "in", list(values)))
        return self

    def limit(self, value):
        self.limit_value = value
        return self

    def order(self, column, desc=False):
        self.order_spec = (column, desc)
        return self

    def _matches(self, row):
        for column, operator, value in self.filters:
            if operator == "eq":
                if row.get(column) != value:
                    return False
            elif row.get(column) not in value:
                return False
        return True

    def _select_rows(self, rows):
        result = [deepcopy(row) for row in rows if self._matches(row)]
        if self.order_spec:
            column, desc = self.order_spec
            result.sort(key=lambda row: row.get(column), reverse=desc)
        if self.limit_value is not None:
            result = result[: self.limit_value]
        return result

    def execute(self):
        rows = self.client.tables.setdefault(self.table, [])
        if self.action == "select":
            return FakeResponse(self._select_rows(rows))

        if self.action == "insert":
            records = self.payload if isinstance(self.payload, list) else [self.payload]
            inserted = []
            for record in records:
                new_row = {"id": str(uuid.uuid4()), **deepcopy(record)}
                new_row.setdefault("created_at", datetime.now(timezone.utc).isoformat())
                rows.append(new_row)
                inserted.append(deepcopy(new_row))
            return FakeResponse(inserted)

        if self.action == "update":
            updated = []
            for row in rows:
                if self._matches(row):
                    row.update(deepcopy(self.payload))
                    updated.append(deepcopy(row))
            return FakeResponse(updated)

        if self.action == "delete":
            deleted = []
            remaining = []
            for row in rows:
                if self._matches(row):
                    deleted.append(deepcopy(row))
                else:
                    remaining.append(row)
            self.client.tables[self.table] = remaining
            return FakeResponse(deleted)

        raise AssertionError(f"Unsupported fake query action: {self.action}")


class FakeSupabaseClient:
    def __init__(self):
        self.tables = {}

    def table(self, name):
        return FakeQuery(self, name)

    def seed(self, table, *rows):
        store = self.tables.setdefault(table, [])
        for row in rows:
            store.append(deepcopy(row))
        return self
