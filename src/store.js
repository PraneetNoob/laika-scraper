import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { load } from './config.js';
import { caseEvent } from './events.js';
export class Store {
  constructor(directory = process.env.LAIKA_DATA_DIR ?? 'var') {
    if (directory !== ':memory:') fs.mkdirSync(directory, { recursive: true });
    this.db = new DatabaseSync(directory === ':memory:' ? directory : path.join(directory, 'laika.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=10000;
      CREATE TABLE IF NOT EXISTS incidents(id TEXT PRIMARY KEY, published_at TEXT NOT NULL, area_id TEXT, source TEXT, status TEXT NOT NULL, data TEXT NOT NULL, confirmed_at TEXT, responded_at TEXT);
      CREATE TABLE IF NOT EXISTS feedback(incident_id TEXT PRIMARY KEY, confirmed INTEGER NOT NULL, terms TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS source_health(source TEXT PRIMARY KEY, checked_at TEXT, status TEXT, detail TEXT);
      CREATE TABLE IF NOT EXISTS volunteers(id TEXT PRIMARY KEY, area_id TEXT, active INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS incidents_area_time ON incidents(area_id,published_at);
      CREATE TABLE IF NOT EXISTS source_state(source TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS source_items(source TEXT NOT NULL, item_id TEXT NOT NULL, seen_at INTEGER NOT NULL, disposition TEXT NOT NULL, PRIMARY KEY(source,item_id));
      CREATE TABLE IF NOT EXISTS outbox(event_id TEXT PRIMARY KEY, payload TEXT NOT NULL, created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL, delivered_at INTEGER, last_error TEXT, lease_until INTEGER NOT NULL DEFAULT 0, lease_owner TEXT);
      CREATE INDEX IF NOT EXISTS outbox_due ON outbox(delivered_at,next_attempt_at,lease_until);
      CREATE TABLE IF NOT EXISTS worker_state(key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  }
  close() { this.db.close(); }
  add(incident) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.db.prepare('INSERT OR IGNORE INTO incidents(id,published_at,area_id,source,status,data) VALUES(?,?,?,?,?,?)').run(incident.id, incident.published_at, incident.geo.area_id, incident.source, 'pending', JSON.stringify(incident));
      if (result.changes && incident.geo.city !== 'OUT_OF_SCOPE') {
        const time = Date.now();
        const event = caseEvent(incident, new Date(time).toISOString());
        this.db.prepare('INSERT INTO outbox(event_id,payload,created_at,next_attempt_at) VALUES(?,?,?,?)').run(`incident.created:${incident.id}`, JSON.stringify(event), time, time);
      }
      this.db.exec('COMMIT');
      return { inserted: result.changes === 1, id: incident.id };
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  sourceState(id) { const row = this.db.prepare('SELECT data FROM source_state WHERE source=?').get(id); return row ? JSON.parse(row.data) : {}; }
  saveSourceState(id, data) { this.db.prepare('INSERT OR REPLACE INTO source_state VALUES(?,?)').run(id, JSON.stringify(data)); }
  seen(source, id) { return Boolean(this.db.prepare('SELECT 1 FROM source_items WHERE source=? AND item_id=?').get(source, id)); }
  markSeen(source, id, disposition) { this.db.prepare('INSERT OR IGNORE INTO source_items VALUES(?,?,?,?)').run(source, id, Date.now(), disposition); }
  seenMany(source, ids) { return new Set(ids.filter(id => this.seen(source, id))); }
  markSeenMany(source, items) { for (const item of items) this.markSeen(source, item.id, item.disposition); }
  claimDelivery(owner, now = Date.now()) {
    return this.db.prepare(`UPDATE outbox SET lease_owner=?,lease_until=? WHERE event_id=(SELECT event_id FROM outbox WHERE delivered_at IS NULL AND next_attempt_at<=? AND lease_until<=? ORDER BY created_at LIMIT 1) RETURNING *`).get(owner, now + 60000, now, now);
  }
  delivered(id, owner, now = Date.now()) { this.db.prepare('UPDATE outbox SET delivered_at=?,attempts=attempts+1,last_error=NULL,lease_until=0,lease_owner=NULL WHERE event_id=? AND lease_owner=?').run(now, id, owner); }
  deliveryFailed(id, owner, next, error) { this.db.prepare('UPDATE outbox SET attempts=attempts+1,next_attempt_at=?,last_error=?,lease_until=0,lease_owner=NULL WHERE event_id=? AND lease_owner=?').run(next, error, id, owner); }
  heartbeat(time = Date.now()) { this.db.prepare('INSERT OR REPLACE INTO worker_state VALUES(?,?)').run('heartbeat', String(time)); }
  acquireWorker(owner, ttl = 300000) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare('SELECT value FROM worker_state WHERE key=?').get('lease');
      const lease = row ? JSON.parse(row.value) : {};
      if (lease.owner !== owner && lease.expires > Date.now()) { this.db.exec('COMMIT'); return false; }
      this.db.prepare('INSERT OR REPLACE INTO worker_state VALUES(?,?)').run('lease', JSON.stringify({ owner, expires: Date.now() + ttl }));
      this.db.exec('COMMIT'); return true;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  releaseWorker(owner) { this.db.prepare("DELETE FROM worker_state WHERE key='lease' AND json_extract(value,'$.owner')=?").run(owner); }
  deliveryStatus(now = Date.now()) {
    const row = this.db.prepare('SELECT count(*) total,sum(delivered_at IS NULL) pending,sum(delivered_at IS NOT NULL) delivered,min(CASE WHEN delivered_at IS NULL THEN created_at END) oldest_pending FROM outbox').get();
    const beat = this.db.prepare('SELECT value FROM worker_state WHERE key=?').get('heartbeat');
    return { total: row.total, pending: row.pending ?? 0, delivered: row.delivered ?? 0, oldest_pending_age_seconds: row.oldest_pending == null ? null : Math.floor((now - row.oldest_pending) / 1000), worker_last_seen_at: beat ? new Date(+beat.value).toISOString() : null, worker_healthy: beat ? now - +beat.value < 90000 : false, sources: this.db.prepare('SELECT source,data FROM source_state').all().map(r => ({ id: r.source, ...JSON.parse(r.data) })) };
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
