import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultCableLibrary, defaultComponentLibrary } from './sample-data.mjs';
import { cleanModel } from '../public/js/part-models.js';
import { cableOfPart, catalogueCables, catalogueComponents, CATALOGUE_SOURCE, componentOfPart } from './catalogue.mjs';
import { normalizePart } from './parts-store.mjs';
import { PartsStore } from './parts-store.mjs';
import { appHome, nowIso, sha256 } from './util.mjs';

export class AppDatabase {
  constructor(databaseDir) {
    this.path = join(databaseDir || appHome(), 'application.sqlite');
    this.database = new DatabaseSync(this.path);
    const schemaPath = new URL('../../../database/application.sql', import.meta.url);
    this.database.exec(readFileSync(schemaPath, 'utf8'));
    this.seedDefaults();
    this.parts = new PartsStore(this.database);
    this.parts.seedCatalogue();
    this.seedCatalogueLibrary();
  }

  close() {
    this.database.close();
  }

  seedDefaults() {
    const now = nowIso();
    const componentStatement = this.database.prepare(`
      INSERT OR IGNORE INTO library_component(
        id, name, category, manufacturer, part_number, tags_json,
        definition_json, content_hash, created_at, modified_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const item of defaultComponentLibrary()) {
      const json = JSON.stringify(item.component);
      componentStatement.run(
        item.id,
        item.name,
        item.category,
        item.manufacturer,
        item.partNumber,
        JSON.stringify(item.tags),
        json,
        sha256(json),
        now,
        now,
      );
    }

    const cableStatement = this.database.prepare(`
      INSERT OR IGNORE INTO library_cable(
        id, name, manufacturer, part_number, tags_json,
        definition_json, content_hash, created_at, modified_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const item of defaultCableLibrary()) {
      const json = JSON.stringify(item.definition);
      cableStatement.run(
        item.id,
        item.name,
        item.manufacturer,
        item.partNumber,
        JSON.stringify(item.tags),
        json,
        sha256(json),
        now,
        now,
      );
    }
  }

  /** The catalogue's connectors and cables in the placeable library: they follow the catalogue of this version. */
  seedCatalogueLibrary() {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const hashOf = (table, id) => this.database.prepare(`SELECT content_hash FROM ${table} WHERE id = ?`).get(id)?.content_hash;
      for (const item of catalogueComponents()) {
        if (hashOf('library_component', item.id) !== sha256(JSON.stringify(item.component))) this.saveComponent(item, { quiet: true });
      }
      for (const item of catalogueCables()) {
        if (hashOf('library_cable', item.id) !== sha256(JSON.stringify(item.definition))) this.saveCable(item, { quiet: true });
      }
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  getSettings() {
    const rows = this.database.prepare('SELECT key, value_json FROM setting ORDER BY key').all();
    const settings = {};
    for (const row of rows) settings[row.key] = JSON.parse(row.value_json);
    return settings;
  }

  setSettings(values) {
    const statement = this.database.prepare(`
      INSERT INTO setting(key, value_json, modified_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, modified_at = excluded.modified_at
    `);
    const now = nowIso();
    this.database.exec('BEGIN IMMEDIATE');
    try {
      for (const [key, value] of Object.entries(values || {})) {
        statement.run(key, JSON.stringify(value), now);
      }
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
    return this.getSettings();
  }

  recordRecentProject(meta, path) {
    this.database.prepare(`
      INSERT INTO recent_project(path, project_uuid, name, last_opened_at, pinned, missing)
      VALUES (?, ?, ?, ?, COALESCE((SELECT pinned FROM recent_project WHERE path = ?), 0), 0)
      ON CONFLICT(path) DO UPDATE SET
        project_uuid = excluded.project_uuid,
        name = excluded.name,
        last_opened_at = excluded.last_opened_at,
        missing = 0
    `).run(path, meta.project_uuid, meta.name, nowIso(), path);
  }

  listRecentProjects() {
    const rows = this.database.prepare(`
      SELECT path, project_uuid, name, last_opened_at, pinned, missing
      FROM recent_project
      ORDER BY pinned DESC, last_opened_at DESC
      LIMIT 30
    `).all();
    const updateMissing = this.database.prepare('UPDATE recent_project SET missing = ? WHERE path = ?');
    return rows.map((row) => {
      const missing = !existsSync(row.path);
      if (missing !== Boolean(row.missing)) updateMissing.run(missing ? 1 : 0, row.path);
      return { ...row, pinned: Boolean(row.pinned), missing };
    });
  }

  setProjectPinned(path, pinned) {
    this.database.prepare('UPDATE recent_project SET pinned = ? WHERE path = ?').run(pinned ? 1 : 0, path);
  }

  listComponents(query = '') {
    const normalized = String(query).trim().toLowerCase();
    const rows = normalized
      ? this.database.prepare(`
          SELECT * FROM library_component
          WHERE lower(name) LIKE ? OR lower(category) LIKE ? OR lower(tags_json) LIKE ?
          ORDER BY category, name
        `).all(`%${normalized}%`, `%${normalized}%`, `%${normalized}%`)
      : this.database.prepare('SELECT * FROM library_component ORDER BY category, name').all();
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      category: row.category,
      manufacturer: row.manufacturer,
      partNumber: row.part_number,
      tags: JSON.parse(row.tags_json),
      component: JSON.parse(row.definition_json),
      modifiedAt: row.modified_at,
    }));
  }

  saveComponent(item, { quiet = false } = {}) {
    const now = nowIso();
    const json = JSON.stringify(item.component);
    this.database.prepare(`
      INSERT INTO library_component(
        id, name, category, manufacturer, part_number, tags_json,
        definition_json, content_hash, created_at, modified_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        category = excluded.category,
        manufacturer = excluded.manufacturer,
        part_number = excluded.part_number,
        tags_json = excluded.tags_json,
        definition_json = excluded.definition_json,
        content_hash = excluded.content_hash,
        modified_at = excluded.modified_at
    `).run(
      item.id,
      item.name,
      item.category || 'custom',
      item.manufacturer || '',
      item.partNumber || '',
      JSON.stringify(item.tags || []),
      json,
      sha256(json),
      now,
      now,
    );
    return quiet ? null : this.listComponents().find((entry) => entry.id === item.id);
  }

  deleteComponent(id) {
    return this.database.prepare('DELETE FROM library_component WHERE id = ?').run(id).changes > 0;
  }

  listCables(query = '') {
    const normalized = String(query).trim().toLowerCase();
    const rows = normalized
      ? this.database.prepare(`
          SELECT * FROM library_cable
          WHERE lower(name) LIKE ? OR lower(part_number) LIKE ? OR lower(tags_json) LIKE ?
          ORDER BY name
        `).all(`%${normalized}%`, `%${normalized}%`, `%${normalized}%`)
      : this.database.prepare('SELECT * FROM library_cable ORDER BY name').all();
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      manufacturer: row.manufacturer,
      partNumber: row.part_number,
      tags: JSON.parse(row.tags_json),
      definition: JSON.parse(row.definition_json),
      modifiedAt: row.modified_at,
    }));
  }

  saveCable(item, { quiet = false } = {}) {
    const now = nowIso();
    const json = JSON.stringify(item.definition);
    this.database.prepare(`
      INSERT INTO library_cable(
        id, name, manufacturer, part_number, tags_json,
        definition_json, content_hash, created_at, modified_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        manufacturer = excluded.manufacturer,
        part_number = excluded.part_number,
        tags_json = excluded.tags_json,
        definition_json = excluded.definition_json,
        content_hash = excluded.content_hash,
        modified_at = excluded.modified_at
    `).run(
      item.id,
      item.name,
      item.manufacturer || '',
      item.partNumber || '',
      JSON.stringify(item.tags || []),
      json,
      sha256(json),
      now,
      now,
    );
    return quiet ? null : this.listCables().find((entry) => entry.id === item.id);
  }

  deleteCable(id) {
    return this.database.prepare('DELETE FROM library_cable WHERE id = ?').run(id).changes > 0;
  }

  library() { return { components: this.listComponents(), cables: this.listCables() }; }

  /** Parts of one's own (from a data sheet or a form): in the store, and connectors and cables also in the library. */
  addOwnParts(list) {
    if (!Array.isArray(list) || !list.length || list.length > 500) throw new Error('Give 1 to 500 parts.');
    const parts = list.map((given) => {
      const part = normalizePart({ ...given, id: '' }, 'user');
      if (!part.mpn) throw new Error('Every part needs a part number.');
      const known = this.parts.getPart(part.mpn);
      if (known?.source === CATALOGUE_SOURCE) throw new Error(`${part.mpn} is already in the catalogue.`);
      const pins = Number(part.specs.pins);
      if (part.kind === 'connector' && !(Number.isInteger(pins) && pins >= 1 && pins <= 600)) throw new Error(`${part.mpn}: give its number of pins (1 to 600).`);
      const model = cleanModel(part.specs.model);
      part.source = 'user';
      part.specs = { ...part.specs, ...(part.kind === 'connector' ? { pins, mount: part.specs.mount === 'board' ? 'board' : 'cable' } : {}) };
      if (model) part.specs.model = part.kind === 'connector' ? { ...model, pins } : model; else delete part.specs.model;
      return part;
    });
    const saved = this.parts.saveParts(parts, 'user');
    for (const part of saved) {
      if (part.kind === 'connector') this.saveComponent(componentOfPart(part, 'MY', 'own'), { quiet: true });
      if (part.kind === 'cable') this.saveCable(cableOfPart(part), { quiet: true });
    }
    return saved;
  }

  deleteOwnPart(id) {
    const part = this.parts.getPart(id), deleted = this.parts.deletePart(id);
    if (deleted && part.kind === 'connector') this.deleteComponent(componentOfPart(part, 'MY', 'own').id);
    if (deleted && part.kind === 'cable') this.deleteCable(cableOfPart(part).id);
    return deleted;
  }
}
