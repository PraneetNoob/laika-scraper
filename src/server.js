import http from 'node:http';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { ingest, lostFoundMatches } from './pipeline.js';
import { publicIncident } from './privacy.js';
import { validateConfig } from './config.js';
export function createServer(store = new Store()) {
  validateConfig();
  return http.createServer(async (req, res) => {
    const json = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(value)); };
    const host = req.headers.host ?? '';
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return json(403, { error: 'Local access only' });
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const pathname = new URL(req.url, `http://${host}`).pathname;
      if (req.method === 'GET' && pathname === '/health') return json(200, { status: 'ok', ...validateConfig() });
      if (req.method === 'GET' && pathname === '/api/incidents') return json(200, store.list().map(publicIncident));
      if (req.method === 'GET' && pathname === '/api/coverage') return json(200, store.coverage());
      if (req.method === 'GET' && pathname === '/api/matches') return json(200, lostFoundMatches(store));
      if (req.method === 'GET' && pathname === '/api/worker') return json(200, store.deliveryStatus());
      if (req.method === 'GET' && ['/', '/app.js'].includes(pathname)) {
        res.setHeader('Content-Type', pathname === '/' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8');
        return res.end(fs.readFileSync(new URL(pathname === '/' ? '../web/index.html' : '../web/app.js', import.meta.url)));
      }
      if (req.method === 'POST') {
        if (req.headers.origin && req.headers.origin !== `http://${host}` || ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) return json(403, { error: 'Cross-origin write blocked' });
        if (!req.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'Use application/json' });
        let body = ''; for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 50000) return json(413, { error: 'Request too large' }); }
        const data = JSON.parse(body);
        if (pathname === '/api/intake') {
          // Browser submissions cannot declare a source trusted or supply OCR output without review.
          const result = ingest({ text: data.text, published_at: data.published_at, source: 'manual', location: data.location }, store);
          return json(200, result.incident ? { ...result, incident: publicIncident(result.incident) } : result);
        }
        if (/^\/api\/review\/[a-f0-9]{24}$/.test(pathname)) {
          if (typeof data.confirmed !== 'boolean') return json(400, { error: 'confirmed must be boolean' });
          return json(200, store.review(pathname.split('/').at(-1), data.confirmed));
        }
      }
      json(404, { error: 'Not found' });
    } catch (error) { json(400, { error: error.message }); }
  });
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.env.HOST && process.env.HOST !== '127.0.0.1') throw new Error('This review UI is local-only; use an authenticated gateway before deploying');
  const server = createServer();
  server.listen(Number(process.env.PORT ?? 3000), '127.0.0.1', () => console.log(`LAIKA review: http://127.0.0.1:${server.address().port}`));
}
