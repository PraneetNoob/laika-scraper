import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { ingest } from '../src/pipeline.js';
import { pollSource, fetchSource, parseFeed } from '../src/connectors.js';
import { deliverPending, validateIngestURL } from '../src/delivery.js';
import { createMockReceiver } from '../src/mock-receiver.js';
import { runCycle } from '../src/worker.js';
import { SupabaseStore } from '../src/supabase-store.js';
const source = { id: 'test_rss', type: 'rss', permission: 'public_feed', url: 'https://example.org/feed', enabled: true, poll_interval_seconds: 60, bengaluru_source: true };
const post = { text: 'Injured dog near Koramangala Bengaluru', published_at: new Date().toISOString(), source: 'test_rss', source_item_id: 'source-guid-1', source_url: 'https://example.org/cases/1' };
const feed = (count = 1) => `<rss><channel>${Array.from({ length: count }, (_, i) => `<item><guid>item-${i}</guid><title>Injured dog near Koramangala Bengaluru</title><link>https://example.org/case/${i}</link><pubDate>${new Date().toUTCString()}</pubDate></item>`).join('')}</channel></rss>`;
const network = { validateURL: async value => new URL(value), fetcher: async () => new Response(feed(), { headers: { ETag: 'v1' } }) };
test('feed checkpoint and seen IDs survive restart without losing or duplicating >100 entries', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'laika-worker-'));
  let store = new Store(directory);
  try {
    const result = await pollSource(store, source, { ...network, fetcher: async () => new Response(feed(103), { headers: { ETag: 'v1' } }) });
    assert.equal(result.inserted, 103);
    assert.equal(store.deliveryStatus().pending, 103);
    store.close(); store = new Store(directory);
    let conditional;
    const replay = await pollSource(store, source, { ...network, fetcher: async (url, opts) => { conditional = opts.headers['If-None-Match']; return new Response(feed(103)); } });
    assert.equal(conditional, 'v1'); assert.equal(replay.inserted, 0); assert.equal(replay.unchanged, 103);
    assert.equal(store.deliveryStatus().pending, 103);
  } finally { store.close(); fs.rmSync(directory, { recursive: true }); }
});
test('ingestion and outbox are atomic, provider IDs deduplicate, and public case schema includes source link', () => {
  const store = new Store(':memory:');
  try {
    const first = ingest(post, store);
    const second = ingest({ ...post, text: `${post.text} updated`, published_at: new Date(Date.now() + 1000).toISOString() }, store);
    assert.equal(second.id, first.id); assert.equal(second.inserted, false);
    const row = store.claimDelivery('owner'); const event = JSON.parse(row.payload);
    assert.equal(event.source_url, post.source_url); assert.equal(event.case_id, first.id);
    assert.equal(event.review_status, 'pending'); assert.deepEqual(event.image_urls, []);
    assert.ok(event.location.confidence); assert.ok(event.detected_at);
    assert.equal(store.claimDelivery('different-owner'), undefined);
  } finally { store.close(); }
});
test('signed webhook survives 500, retries with same event ID, and receiver rejects forged/old messages', async () => {
  const store = new Store(':memory:'), saved = new Map(), secret = 'test-secret-not-production';
  let storageFailures = 1;
  const receiver = createMockReceiver({ secret, log: () => {}, saveCase: async (payload, id) => { if (storageFailures-- > 0) throw new Error('storage unavailable'); const fresh = !saved.has(id); saved.set(id, payload); return fresh; } });
  await new Promise(resolve => receiver.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${receiver.address().port}/cases`;
  try {
    ingest(post, store);
    const attempts = [];
    const fetcher = async (u, init) => { attempts.push(init); if (attempts.length === 1) return new Response('', { status: 500 }); return fetch(u, init); };
    assert.equal((await deliverPending(store, { url, secret, fetcher }))[0].status, 'retry');
    assert.equal(store.deliveryStatus().pending, 1);
    // Keep signature timestamp real while making the retry eligible.
    store.db.exec('UPDATE outbox SET next_attempt_at=0');
    assert.equal((await deliverPending(store, { url, secret, fetcher }))[0].status, 'retry'); // storage failure
    store.db.exec('UPDATE outbox SET next_attempt_at=0');
    assert.equal((await deliverPending(store, { url, secret, fetcher }))[0].status, 'delivered');
    assert.equal(store.deliveryStatus().pending, 0); assert.equal(saved.size, 1);
    assert.equal(attempts[0].headers['Idempotency-Key'], attempts[2].headers['Idempotency-Key']);
    const good = attempts[2];
    assert.equal((await fetch(url, { ...good, body: `${good.body} ` })).status, 401);
    assert.equal((await fetch(url, { ...good, headers: { ...good.headers, 'X-Laika-Timestamp': '1' } })).status, 401);
    assert.equal((await fetch(url, good)).status, 200); // lost-ACK replay, only one stored case
    assert.equal(saved.size, 1);
  } finally { await new Promise(resolve => receiver.close(resolve)); store.close(); }
});
test('rate limits preserve checkpoints, 403 suspends without bypass, 304 retains etag', async () => {
  const store = new Store(':memory:');
  try {
    await pollSource(store, source, network);
    const before = store.sourceState(source.id);
    const limited = await pollSource(store, source, { ...network, now: 1000, fetcher: async () => new Response('', { status: 429, headers: { 'Retry-After': '600' } }) });
    assert.ok(limited.next_poll_at >= 601000); assert.equal(store.sourceState(source.id).etag, before.etag);
    await pollSource(store, source, { ...network, fetcher: async () => new Response(null, { status: 304 }) });
    assert.equal(store.sourceState(source.id).etag, before.etag);
    await pollSource(store, source, { ...network, fetcher: async () => new Response('', { status: 403 }) });
    assert.equal(store.sourceState(source.id).suspended, true);
    let fetched = false;
    await pollSource(store, source, { ...network, fetcher: async () => { fetched = true; } });
    assert.equal(fetched, false);
  } finally { store.close(); }
});
test('a failed source does not prevent healthy collection and source due times prevent overpolling', async () => {
  const store = new Store(':memory:');
  try {
    const sources = [{ ...source, id: 'broken', url: 'https://example.org/broken' }, source];
    const opts = { sources, log: () => {}, validateURL: network.validateURL, fetcher: async u => u.pathname === '/broken' ? new Response('', { status: 503 }) : new Response(feed()) };
    const first = await runCycle(store, opts);
    assert.equal(first.sources[0].status, 'unavailable'); assert.equal(first.sources[1].inserted, 1);
    assert.equal((await runCycle(store, opts)).sources.length, 0);
  } finally { store.close(); }
});
test('Telegram checkpoints move only after persistence and public posts retain their t.me link', async () => {
  const store = new Store(':memory:');
  try {
    const telegram = { ...source, id: 'telegram', type: 'telegram_bot', permission: 'bot_intake', allowed_chat_ids: ['10'] };
    const data = { ok: true, result: [{ update_id: 25, channel_post: { chat: { id: 10, username: 'test_public_channel' }, message_id: 3, date: Math.floor(Date.now() / 1000), text: post.text } }] };
    await pollSource(store, telegram, { env: { TELEGRAM_BOT_TOKEN: 'fake-test-token' }, fetcher: async () => new Response(JSON.stringify(data)) });
    assert.equal(store.sourceState('telegram').offset, 26);
    assert.equal(store.list()[0].source_url, 'https://t.me/test_public_channel/3');
    const old = store.sourceState('telegram');
    await pollSource(store, telegram, { env: { TELEGRAM_BOT_TOKEN: 'fake-test-token' }, fetcher: async () => new Response('bad') });
    assert.equal(store.sourceState('telegram').offset, old.offset);
  } finally { store.close(); }
});
test('lease release and outbox lease expiry allow restart recovery', () => {
  const store = new Store(':memory:');
  try {
    assert.equal(store.acquireWorker('one'), true); assert.equal(store.acquireWorker('two'), false);
    store.releaseWorker('one'); assert.equal(store.acquireWorker('two'), true);
    ingest(post, store); const row = store.claimDelivery('crashed', Date.now());
    assert.equal(store.claimDelivery('restarted', Date.now()), undefined);
    assert.equal(store.claimDelivery('restarted', Date.now() + 61000).event_id, row.event_id);
  } finally { store.close(); }
});
test('English news ignores Hindi bail and national-feed stories need headline/URL city context', async () => {
  const store = new Store(':memory:');
  try {
    const entries = [
      ['crime', 'Man gets bail after murder', 'Unconscious victim found in Bengaluru'],
      ['outside', 'Dog injured after accident', 'Rescue team in Kollegal'],
      ['real', 'Bengaluru dog hit by car needs rescue', 'Injured dog near Koramangala']
    ];
    const xml = `<rss><channel>${entries.map(([id, title, description]) => `<item><guid>${id}</guid><title>${title}</title><description>${description}</description><link>https://example.org/${id}</link><pubDate>${new Date().toUTCString()}</pubDate></item>`).join('')}</channel></rss>`;
    const result = await pollSource(store, { ...source, language_hint: 'en', require_headline_animal: true, scope_policy: 'headline_or_url_bengaluru' }, { ...network, fetcher: async () => new Response(xml) });
    assert.equal(result.inserted, 1); assert.equal(result.filtered, 2);
    assert.equal(store.list()[0].source_url, 'https://example.org/real');
  } finally { store.close(); }
});
test('Reddit uses official OAuth and keeps public permalinks and a persistent head checkpoint', async () => {
  const calls = [];
  const reddit = { ...source, id: 'reddit_test', type: 'reddit_oauth', permission: 'official_api', subreddit: 'bangalore' };
  const result = await fetchSource(reddit, { head_id: 't3_old' }, {
    env: { REDDIT_CLIENT_ID: 'test_client', REDDIT_CLIENT_SECRET: 'not-a-real-secret' },
    fetcher: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).includes('access_token')) return new Response(JSON.stringify({ access_token: 'fake-test-access', expires_in: 3600 }));
      return new Response(JSON.stringify({ data: { children: [
        { data: { name: 't3_new', title: post.text, selftext: '', permalink: '/r/bangalore/comments/new/rescue/', created_utc: Date.now() / 1000 } },
        { data: { name: 't3_old' } }
      ], after: null } }));
    }
  });
  assert.match(calls[0].url, /^https:\/\/www.reddit.com\/api\/v1\/access_token/);
  assert.equal(calls[1].init.headers.Authorization, 'Bearer fake-test-access');
  assert.equal(result.posts.length, 1); assert.equal(result.checkpoint.head_id, 't3_new');
  assert.equal(result.posts[0].source_url, 'https://www.reddit.com/r/bangalore/comments/new/rescue/');
});
test('Supabase adapter handles minimal REST responses and does not log server errors/secrets', async () => {
  const requests = [];
  const store = new SupabaseStore({ url: 'https://project.supabase.co', key: 'test-only-secret', fetcher: async (url, init) => { requests.push({ url, init }); return new Response(null, { status: 201 }); } });
  await store.markSeenMany('source', [{ id: 'post-1', disposition: 'candidate' }]);
  assert.equal(requests[0].init.headers.apikey, 'test-only-secret');
  const failure = new SupabaseStore({ url: 'https://project.supabase.co', key: 'test-only-secret', fetcher: async () => new Response('do not expose me', { status: 500 }) });
  await assert.rejects(failure.sourceState('source'), { message: 'Supabase state HTTP 500' });
});
test('malformed feeds retain retryability and missing feed times are explicitly estimated', () => {
  assert.throws(() => parseFeed('<html><body>blocked</body></html>'));
  assert.throws(() => parseFeed('<rss>'));
  const parsed = parseFeed('<rss><channel><item><title>Dog injured</title></item></channel></rss>', { observedAt: '2026-12-09T00:00:00Z' });
  assert.equal(parsed[0].timestamp_estimated, true);
});
test('backend endpoint validation rejects credential leakage, plaintext remote URLs and private targets', async () => {
  await assert.rejects(validateIngestURL('https://example.org/cases?secret=123'));
  await assert.rejects(validateIngestURL('http://example.org/cases'));
  await assert.rejects(validateIngestURL('https://127.0.0.1/cases'));
  assert.equal((await validateIngestURL('http://127.0.0.1:3001/cases')).port, '3001');
});
