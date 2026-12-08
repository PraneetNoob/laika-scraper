import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { timingSafeEqual } from 'node:crypto';
import { signature } from './delivery.js';
export const LOCAL_SECRET = 'local-mock-only-not-for-production';
export function createMockReceiver({ directory = 'var/mock', secret = LOCAL_SECRET, log = console.log, saveCase } = {}) {
  if (!saveCase && directory !== ':memory:') fs.mkdirSync(directory, { recursive: true });
  const db = saveCase ? null : new DatabaseSync(directory === ':memory:' ? directory : path.join(directory, 'cases.sqlite'));
  db?.exec('PRAGMA busy_timeout=10000; CREATE TABLE IF NOT EXISTS cases(case_id TEXT PRIMARY KEY,event_id TEXT UNIQUE NOT NULL,payload TEXT NOT NULL,received_at TEXT NOT NULL);');
  const server = http.createServer(async (req, res) => {
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
    if (req.method === 'GET' && req.url === '/health') return json(200, { status: 'ok', mock: true });
    if (req.method !== 'POST' || req.url !== '/cases') return json(404, { error: 'Not found' });
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 200000) return json(413, { error: 'Too large' }); chunks.push(chunk); }
      const body = Buffer.concat(chunks).toString('utf8');
      const timestamp = req.headers['x-laika-timestamp'], supplied = req.headers['x-laika-signature'];
      if (!/^\d+$/.test(timestamp ?? '') || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return json(401, { error: 'Expired or invalid timestamp' });
      const expected = Buffer.from(signature(secret, timestamp, body)), received = Buffer.from(supplied ?? '');
      if (expected.length !== received.length || !timingSafeEqual(expected, received)) return json(401, { error: 'Invalid signature' });
      const payload = JSON.parse(body), eventId = req.headers['idempotency-key'];
      if (!payload.case_id || eventId !== `incident.created:${payload.case_id}` || typeof payload.description !== 'string') return json(400, { error: 'Invalid case payload' });
      const inserted = saveCase ? await saveCase(payload, eventId) : db.prepare('INSERT OR IGNORE INTO cases VALUES(?,?,?,?)').run(payload.case_id, eventId, body, new Date().toISOString()).changes === 1;
      if (inserted) log(JSON.stringify({ event: 'mock_case_stored', case_id: payload.case_id, source: payload.source, source_url: payload.source_url }));
      json(inserted ? 201 : 200, { case_id: payload.case_id, duplicate: !inserted });
    } catch { json(400, { error: 'Invalid request' }); }
  });
  server.on('close', () => db?.close());
  return server;
}
