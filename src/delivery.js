import { createHmac, randomUUID } from 'node:crypto';
import { assertPublicURL, retryAfterMs } from './connectors.js';
export function signature(secret, timestamp, body) { return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`; }
export async function validateIngestURL(value) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash) throw new Error('Ingest URL must not contain credentials, query parameters or fragments');
  if (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)) return url;
  return assertPublicURL(value);
}
export async function deliverPending(store, { url, secret, fetcher = fetch, signal, limit = 50, now = () => Date.now(), owner = randomUUID() } = {}) {
  if (!url || !secret) throw new Error('Backend URL and signing secret are required');
  const results = [];
  for (let n = 0; n < limit && !signal?.aborted; n++) {
    const row = await store.claimDelivery(owner, now());
    if (!row) break;
    const timestamp = String(Math.floor(now() / 1000));
    try {
      const response = await fetcher(url, { method: 'POST', redirect: 'manual', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000), headers: { 'Content-Type': 'application/json', 'X-Laika-Timestamp': timestamp, 'X-Laika-Signature': signature(secret, timestamp, row.payload), 'Idempotency-Key': row.event_id }, body: row.payload });
      await response.body?.cancel();
      if (response.ok) { await store.delivered(row.event_id, owner, now()); results.push({ event_id: row.event_id, status: 'delivered' }); }
      else {
        // All errors remain durable, including a backend validation/auth failure.
        const delay = Math.max(retryAfterMs(response.headers.get('retry-after'), now()), Math.min(3600000, 5000 * 2 ** Math.min(row.attempts, 10)));
        await store.deliveryFailed(row.event_id, owner, now() + delay, `Backend HTTP ${response.status}`);
        results.push({ event_id: row.event_id, status: 'retry', http_status: response.status });
        if ([401, 403, 429, 503].includes(response.status)) break;
      }
    } catch {
      // Neither the endpoint URL nor arbitrary response bodies/errors enter logs.
      await store.deliveryFailed(row.event_id, owner, now() + Math.min(3600000, 5000 * 2 ** Math.min(row.attempts, 10)), 'Backend request failed');
      results.push({ event_id: row.event_id, status: 'retry' });
      break;
    }
  }
  return results;
}
