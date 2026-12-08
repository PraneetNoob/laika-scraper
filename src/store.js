import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { load } from './config.js';
export class Store {
  constructor(directory = process.env.LAIKA_DATA_DIR ?? 'var') {
    if (directory !== ':memory:') fs.mkdirSync(directory, { recursive: true });
    this.db = new DatabaseSync(directory === ':memory:' ? directory : path.join(directory, 'laika.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS incidents(id TEXT PRIMARY KEY, published_at TEXT NOT NULL, area_id TEXT, source TEXT, status TEXT NOT NULL, data TEXT NOT NULL, confirmed_at TEXT, responded_at TEXT);
      CREATE TABLE IF NOT EXISTS feedback(incident_id TEXT PRIMARY KEY, confirmed INTEGER NOT NULL, terms TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS source_health(source TEXT PRIMARY KEY, checked_at TEXT, status TEXT, detail TEXT);
      CREATE TABLE IF NOT EXISTS volunteers(id TEXT PRIMARY KEY, area_id TEXT, active INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS incidents_area_time ON incidents(area_id,published_at);`);
  }
  close() { this.db.close(); }
  add(incident) {
    const result = this.db.prepare('INSERT OR IGNORE INTO incidents(id,published_at,area_id,source,status,data) VALUES(?,?,?,?,?,?)').run(incident.id, incident.published_at, incident.geo.area_id, incident.source, 'pending', JSON.stringify(incident));
    return { inserted: result.changes === 1, id: incident.id };
  }
  list() { return this.db.prepare('SELECT * FROM incidents ORDER BY published_at DESC').all().map(r => ({ ...JSON.parse(r.data), status: r.status })); }
  review(id, confirmed, now = new Date()) {
    const row = this.db.prepare('SELECT * FROM incidents WHERE id=?').get(id);
    if (!row) throw new Error('Incident not found');
    const data = JSON.parse(row.data);
    this.db.exec('BEGIN');
    try {
      this.db.prepare('UPDATE incidents SET status=?,confirmed_at=? WHERE id=?').run(confirmed ? 'confirmed' : 'rejected', now.toISOString(), id);
      this.db.prepare('INSERT OR REPLACE INTO feedback VALUES(?,?,?)').run(id, Number(confirmed), JSON.stringify(data.classification.animal_hits.concat(data.classification.situation_hits).map(h => h.term)));
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return { id, status: confirmed ? 'confirmed' : 'rejected', alert_sent: false };
  }
  health(source, status, detail = '') { this.db.prepare('INSERT OR REPLACE INTO source_health VALUES(?,?,?,?)').run(source, new Date().toISOString(), status, detail); }
  coverage(now = new Date()) {
    const rows = this.db.prepare('SELECT * FROM incidents WHERE published_at>=? AND status!=?').all(new Date(now - 30 * 86400_000).toISOString(), 'rejected');
    const health = this.db.prepare('SELECT * FROM source_health').all();
    const ledger = load('areas_blr').areas.map(a => {
      const incidents = rows.filter(r => r.area_id === a.area_id);
      const recent = incidents.filter(r => Date.parse(r.published_at) >= now - 7 * 86400_000);
      const active = new Set(recent.map(r => r.source).filter(s => health.some(h => h.source === s && h.status === 'ok' && Date.parse(h.checked_at) >= now - 7 * 86400_000)));
      const responses = incidents.filter(r => r.responded_at).map(r => (Date.parse(r.responded_at) - Date.parse(r.published_at)) / 60000).sort((a, b) => a - b);
      const middle = Math.floor(responses.length / 2);
      return { area_id: a.area_id, area: a.canonical_name, last_post_seen_at: incidents.map(r => r.published_at).sort().at(-1) ?? null, posts_30d: incidents.length, sources_active: active.size, volunteers_active: this.db.prepare('SELECT count(*) AS n FROM volunteers WHERE area_id=? AND active=1').get(a.area_id).n, status: active.size ? 'signals_seen' : 'dark', median_response_minutes: responses.length ? responses.length % 2 ? responses[middle] : (responses[middle - 1] + responses[middle]) / 2 : null };
    });
    return { generated_at: now.toISOString(), ledger, dark_areas: ledger.filter(a => a.status === 'dark'), top_incidents: [...ledger].sort((a, b) => b.posts_30d - a.posts_30d).slice(0, 20), source_health: health, out_of_scope: this.list().filter(i => i.geo.city === 'OUT_OF_SCOPE').length };
  }
  precision() {
    const terms = new Map();
    for (const row of this.db.prepare('SELECT * FROM feedback').all()) for (const term of new Set(JSON.parse(row.terms))) {
      const stat = terms.get(term) ?? { term, hits: 0, confirmed: 0 };
      stat.hits++; stat.confirmed += row.confirmed; terms.set(term, stat);
    }
    const sorted = [...terms.values()].map(s => ({ ...s, precision: s.confirmed / s.hits })).sort((a, b) => a.precision - b.precision);
    return { worst: sorted.slice(0, 20), best: sorted.slice(-20).reverse() };
  }
}
