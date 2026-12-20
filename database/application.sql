PRAGMA foreign_keys = ON;
PRAGMA trusted_schema = OFF;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS app_migration (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS setting (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL CHECK (json_valid(value_json)),
    modified_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS recent_project (
    path TEXT PRIMARY KEY,
    project_uuid TEXT,
    name TEXT NOT NULL,
    last_opened_at TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
    missing INTEGER NOT NULL DEFAULT 0 CHECK (missing IN (0, 1))
) STRICT;

CREATE INDEX IF NOT EXISTS ix_recent_project_opened
ON recent_project(pinned DESC, last_opened_at DESC);

CREATE TABLE IF NOT EXISTS library_component (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    manufacturer TEXT NOT NULL DEFAULT '',
    part_number TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags_json)),
    definition_json TEXT NOT NULL CHECK (json_valid(definition_json)),
    content_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    modified_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS library_cable (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    manufacturer TEXT NOT NULL DEFAULT '',
    part_number TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags_json)),
    definition_json TEXT NOT NULL CHECK (json_valid(definition_json)),
    content_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    modified_at TEXT NOT NULL
) STRICT;

-- The parts store: one searchable table of real parts (the connector and cable catalogue, and the parts other tools
-- such as the embeddyn Lab send), and the bill of materials of each assembly that uses them (parts-store.mjs).
CREATE TABLE IF NOT EXISTS part (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    manufacturer TEXT NOT NULL DEFAULT '',
    mpn TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    package TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL DEFAULT 'each',
    supplier TEXT NOT NULL DEFAULT '',
    supplier_pn TEXT NOT NULL DEFAULT '',
    datasheet TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'user',
    checked TEXT NOT NULL DEFAULT '',
    specs_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(specs_json)),
    mates_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(mates_json)),
    contacts_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(contacts_json)),
    links_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(links_json)),
    modified_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS ix_part_mpn ON part(mpn, manufacturer);
CREATE INDEX IF NOT EXISTS ix_part_kind ON part(kind);

CREATE TABLE IF NOT EXISTS bom_assembly (
    name TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    links_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(links_json)),
    modified_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS bom_line (
    id TEXT PRIMARY KEY,
    assembly TEXT NOT NULL REFERENCES bom_assembly(name) ON DELETE CASCADE,
    origin TEXT NOT NULL,
    ref TEXT NOT NULL,
    part_id TEXT NOT NULL REFERENCES part(id) ON DELETE CASCADE,
    quantity REAL NOT NULL DEFAULT 1 CHECK (quantity >= 0),
    unit TEXT NOT NULL DEFAULT 'each',
    notes TEXT NOT NULL DEFAULT '',
    links_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(links_json)),
    modified_at TEXT NOT NULL,
    UNIQUE (assembly, origin, ref, part_id)
) STRICT;

CREATE INDEX IF NOT EXISTS ix_bom_line_part ON bom_line(part_id);

INSERT OR IGNORE INTO app_migration(version, name, applied_at)
VALUES (1, 'initial_application_database', '2026-08-26T00:00:00Z');
