import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { Store } from './store.js';
import { SupabaseStore } from './supabase-store.js';
import { load, validateConfig } from './config.js';
import { pollSource } from './connectors.js';
import { deliverPending, validateIngestURL } from './delivery.js';
import { createMockReceiver, LOCAL_SECRET } from './mock-receiver.js';
export function enabledSources() {
  const sources = load('sources').sources.filter(s => s.enabled);
  const ids = new Set();
  for (const source of sources) {
    if (!/^[a-z0-9_-]{1,80}$/i.test(source.id ?? '') || ids.has(source.id)) throw new Error('Source IDs must be unique and use letters, numbers, underscores or hyphens');
    ids.add(source.id);
    if (!['rss', 'telegram_bot', 'reddit_oauth'].includes(source.type)) throw new Error(`Unsupported source type: ${source.id}`);
    if (source.poll_interval_seconds != null && (!Number.isFinite(source.poll_interval_seconds) || source.poll_interval_seconds <= 0)) throw new Error('Invalid source polling interval');
  }
  return sources;
}
export async function runCycle(store, { sources = enabledSources(), signal, log = console.log, ...options } = {}) {
  await store.heartbeat();
  const sourceResults = [];
  for (const source of sources) {
    if (signal?.aborted) break;
    const state = await store.sourceState(source.id);
    if ((state.next_poll_at ?? 0) > Date.now() || state.suspended) continue;
    const result = await pollSource(store, source, { ...options, signal });
    sourceResults.push(result); log(JSON.stringify({ event: 'source_poll', ...result }));
    if (options.delivery) await deliverPending(store, { ...options.delivery, signal, limit: 20 });
  }
  const deliveries = options.delivery ? await deliverPending(store, { ...options.delivery, signal, limit: 50 }) : [];
  await store.heartbeat();
  const status = await store.deliveryStatus();
  log(JSON.stringify({ event: 'worker_cycle', sources_polled: sourceResults.length, delivery_attempts: deliveries.length, pending: status.pending, delivered: status.delivered }));
  return { sources: sourceResults, deliveries, status };
}
export async function main(args = process.argv.slice(2)) {
  const once = args.includes('--once');
  if (args.some(a => !['--once', '--loop'].includes(a)) || once && args.includes('--loop')) throw new Error('Use --once or --loop');
  validateConfig();
  const sources = enabledSources();
  if (!sources.length) throw new Error('No enabled sources; configure config/sources.yml');
  const remote = process.env.LAIKA_STATE_DRIVER === 'supabase';
  if (process.env.GITHUB_ACTIONS === 'true' && !remote) throw new Error('GitHub Actions requires persistent Supabase state');
  if (process.env.LAIKA_INGEST_URL && !process.env.LAIKA_INGEST_SECRET) throw new Error('Set LAIKA_INGEST_SECRET for the configured backend');
  const store = remote ? new SupabaseStore() : new Store();
  const owner = randomUUID(), controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  let mock, url = process.env.LAIKA_INGEST_URL, locked = false;
  try {
    locked = await store.acquireWorker(owner);
    if (!locked) { console.log(JSON.stringify({ event: 'worker_already_running' })); return; }
    if (!url) {
      mock = createMockReceiver({ directory: `${process.env.LAIKA_DATA_DIR ?? 'var'}/mock`, secret: process.env.LAIKA_INGEST_SECRET ?? LOCAL_SECRET, ...(remote ? { saveCase: (payload, eventId) => store.saveMockCase(payload, eventId) } : {}) });
      await new Promise((resolve, reject) => { mock.once('error', reject); mock.listen(0, '127.0.0.1', resolve); });
      url = `http://127.0.0.1:${mock.address().port}/cases`;
      console.log(JSON.stringify({ event: 'local_mock_started', url, storage: remote ? 'Supabase laika_mock_cases' : `${process.env.LAIKA_DATA_DIR ?? 'var'}/mock/cases.sqlite` }));
    }
    await validateIngestURL(url);
    do {
      if (!await store.acquireWorker(owner)) throw new Error('Worker lease lost');
      await runCycle(store, { sources: enabledSources(), signal: controller.signal, delivery: { url, secret: process.env.LAIKA_INGEST_SECRET ?? LOCAL_SECRET } });
      if (once || controller.signal.aborted) break;
      await sleep(5000, undefined, { signal: controller.signal });
    } while (!controller.signal.aborted);
  } catch (error) { if (!controller.signal.aborted) throw error; }
  finally {
    if (mock) await new Promise(resolve => mock.close(resolve));
    if (locked) await store.releaseWorker(owner);
    store.close(); process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch(error => { console.error(error.message); process.exitCode = 1; });
