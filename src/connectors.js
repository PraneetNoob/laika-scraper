import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { createHash } from 'node:crypto';
import { load } from './config.js';
import { ingestAsync } from './pipeline.js';
import { classify } from './filter.js';
const parser = new XMLParser({ ignoreAttributes: false, processEntities: false });
const plain = value => typeof value === 'string' ? value : value?.['#text'] ?? '';
const redditTokens = new Map();
export function parseFeed(xml, { observedAt } = {}) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('DTD and entities are not allowed');
  if (XMLValidator.validate(xml) !== true) throw new Error('Malformed XML feed');
  const doc = parser.parse(xml);
  if (!doc.rss?.channel && !doc.feed) throw new Error('Response is not an RSS/Atom feed');
  const items = doc.rss?.channel?.item ?? doc.feed?.entry ?? [];
  return (Array.isArray(items) ? items : [items]).map(i => {
    const links = Array.isArray(i.link) ? i.link : [i.link];
    const link = links.find(l => typeof l === 'string' || l?.['@_rel'] === 'alternate') ?? links[0];
    const time = i.pubDate ?? i.published ?? i.updated;
    const validTime = Number.isFinite(Date.parse(time));
    return { title: plain(i.title).replace(/<[^>]*>/g, ' '), text: `${plain(i.title)} ${plain(i['content:encoded'] ?? i.content ?? i.description ?? i.summary)}`.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'"), published_at: validTime ? new Date(time).toISOString() : observedAt, timestamp_estimated: !validTime, source_url: typeof link === 'string' ? link : link?.['@_href'], source_item_id: plain(i.guid ?? i.id) || (typeof link === 'string' ? link : link?.['@_href']) };
  }).filter(i => i.published_at);
}
export function privateIP(ip) {
  if (ip.includes(':')) return !/^2[0-9a-f]{3}:/i.test(ip);
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127 || a >= 224;
}
export async function assertPublicURL(value) {
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) throw new Error('Only public HTTPS sources are supported');
  const ips = isIP(u.hostname) ? [{ address: u.hostname }] : await lookup(u.hostname, { all: true });
  if (!ips.length || ips.some(i => privateIP(i.address))) throw new Error('Private network source rejected');
  return u;
}
export class SourceError extends Error {
  constructor(message, status, retryAfter = 0) { super(message); this.status = status; this.retryAfter = retryAfter; }
}
export function retryAfterMs(value, now = Date.now()) {
  if (!value) return 0;
  return /^\d+$/.test(value) ? +value * 1000 : Math.max(0, Date.parse(value) - now) || 0;
}
export async function boundedText(response, limit = 2_000_000) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty response');
  let size = 0; const chunks = [];
  while (true) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > limit) { await reader.cancel(); throw new Error('Response too large'); } chunks.push(Buffer.from(value)); }
  return Buffer.concat(chunks).toString('utf8');
}
export async function fetchSource(source, state, { fetcher = fetch, validateURL = assertPublicURL, signal, env = process.env } = {}) {
  const options = { redirect: 'manual', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000), headers: { 'User-Agent': env.SOURCE_USER_AGENT ?? 'LaikaScraper/0.2 (+https://github.com/PraneetNoob/laika-scraper)' } };
  const request = async (url, init = {}) => {
    const response = await fetcher(url, { ...options, ...init, headers: { ...options.headers, ...init.headers } });
    if (response.status === 304) return response;
    if (!response.ok) throw new SourceError(`Source HTTP ${response.status}`, response.status, retryAfterMs(response.headers.get('retry-after')));
    return response;
  };
  if (source.type === 'rss' && source.permission === 'public_feed') {
    const url = await validateURL(source.url);
    const response = await request(url, { headers: { ...(state.etag ? { 'If-None-Match': state.etag } : {}), ...(state.last_modified ? { 'If-Modified-Since': state.last_modified } : {}) } });
    if (response.status === 304) return { posts: [], checkpoint: {}, unchanged: true };
    const posts = parseFeed(await boundedText(response), { observedAt: new Date().toISOString() });
    return { posts, checkpoint: { etag: response.headers.get('etag'), last_modified: response.headers.get('last-modified') } };
  }
  if (source.type === 'telegram_bot' && source.permission === 'bot_intake') {
    const token = env[source.token_env ?? 'TELEGRAM_BOT_TOKEN'];
    if (!token) throw new SourceError('Telegram bot credential is missing', 401);
    const response = await request(`https://api.telegram.org/bot${token}/getUpdates`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ offset: state.offset ?? 0, limit: 100, timeout: 0, allowed_updates: ['message', 'channel_post'] }) });
    const data = JSON.parse(await boundedText(response));
    if (!data.ok) throw new SourceError('Telegram API rejected the request', data.error_code ?? 500, (data.parameters?.retry_after ?? 0) * 1000);
    const posts = data.result.flatMap(update => {
      const m = update.message ?? update.channel_post;
      if (!m || !(m.text ?? m.caption)) return [];
      if (source.allowed_chat_ids?.length && !source.allowed_chat_ids.map(String).includes(String(m.chat.id))) return [];
      return [{ text: m.text ?? m.caption, published_at: new Date(m.date * 1000).toISOString(), source_item_id: `${m.chat.id}:${m.message_id}`, source_url: m.chat.username ? `https://t.me/${m.chat.username}/${m.message_id}` : null }];
    });
    return { posts, checkpoint: { offset: data.result.length ? Math.max(...data.result.map(u => u.update_id)) + 1 : state.offset ?? 0 } };
  }
  if (source.type === 'reddit_oauth' && source.permission === 'official_api') {
    if (!/^[A-Za-z0-9_]{2,50}$/.test(source.subreddit ?? '')) throw new SourceError('Invalid subreddit setting', 400);
    const client = env.REDDIT_CLIENT_ID, secret = env.REDDIT_CLIENT_SECRET;
    if (!client || !secret) throw new SourceError('Reddit approved API credentials are missing', 401);
    let cached = redditTokens.get(client);
    if (!cached || cached.expires <= Date.now()) {
      const response = await request('https://www.reddit.com/api/v1/access_token', { method: 'POST', headers: { Authorization: `Basic ${Buffer.from(`${client}:${secret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' });
      const data = JSON.parse(await boundedText(response));
      if (!data.access_token) throw new SourceError('Reddit token request rejected', 401);
      cached = { token: data.access_token, expires: Date.now() + Math.max(0, (data.expires_in - 60) * 1000) }; redditTokens.set(client, cached);
    }
    const posts = []; let after = state.backfill_after ?? null, newest = state.scan_head ?? null, complete = false;
    for (let page = 0; page < 5; page++) {
      const url = new URL(`https://oauth.reddit.com/r/${source.subreddit}/new`);
      url.searchParams.set('limit', '100'); if (after) url.searchParams.set('after', after);
      const response = await request(url, { headers: { Authorization: `Bearer ${cached.token}` } });
      const data = JSON.parse(await boundedText(response));
      const children = data.data?.children;
      if (!Array.isArray(children)) throw new Error('Invalid Reddit response');
      newest ??= children[0]?.data?.name;
      for (const { data: p } of children) {
        if (p.name === state.head_id) { complete = true; break; }
        if (p.removed_by_category || p.selftext === '[removed]' || p.selftext === '[deleted]') continue;
        posts.push({ source_item_id: p.name, text: `${p.title}\n${p.selftext ?? ''}`, source_url: `https://www.reddit.com${p.permalink}`, published_at: new Date(p.created_utc * 1000).toISOString() });
      }
      after = data.data.after;
      if (complete || !after) { complete = true; break; }
      if (Number(response.headers.get('x-ratelimit-remaining')) < 2 && response.headers.has('x-ratelimit-remaining')) break;
      await new Promise(resolve => setTimeout(resolve, 1100));
    }
    return { posts, checkpoint: complete ? { head_id: newest ?? state.head_id, scan_head: null, backfill_after: null } : { scan_head: newest, backfill_after: after } };
  }
  throw new SourceError('Unsupported source type or permission setting', 400);
}
export async function pollSource(store, source, options = {}) {
  const now = options.now ?? Date.now(), state = await store.sourceState(source.id);
  if (state.suspended) return { source: source.id, status: 'suspended' };
  const interval = Math.max(source.type === 'telegram_bot' ? 5 : 60, source.poll_interval_seconds ?? 300) * 1000;
  try {
    const result = await fetchSource(source, state, options);
    let inserted = 0, filtered = 0, unchanged = 0;
    const identified = result.posts.map(post => ({ ...post, identity: String(post.source_item_id || createHash('sha256').update(`${post.text}|${post.published_at}`).digest('hex')) }));
    const seen = await store.seenMany(source.id, identified.map(p => p.identity)), completed = [];
    for (const post of identified) {
      const identity = post.identity;
      if (seen.has(identity)) { unchanged++; continue; }
      if (source.require_headline_animal && !classify({ text: post.title ?? '', published_at: post.published_at }, { placeHit: true, languageHint: source.language_hint }).candidate) {
        filtered++; completed.push({ id: identity, disposition: 'news_headline_without_animal' }); continue;
      }
      if (source.scope_policy === 'headline_or_url_bengaluru' && !/\b(bengaluru|bangalore|blr)\b/i.test(`${post.title ?? ''} ${post.source_url ?? ''}`)) {
        filtered++; completed.push({ id: identity, disposition: 'news_outside_local_scope' }); continue;
      }
      const record = await ingestAsync({ ...post, text: post.text.slice(0, 20000), language_hint: source.language_hint, source_item_id: identity, source: source.id, bengaluru_source: Boolean(source.bengaluru_source), source_area_id: source.area_id }, store);
      if (record.inserted) inserted++; else filtered++;
      completed.push({ id: identity, disposition: record.accepted ? 'candidate' : record.classification.reason });
      seen.add(identity);
    }
    await store.markSeenMany(source.id, completed);
    await store.saveSourceState(source.id, { ...state, ...result.checkpoint, next_poll_at: now + interval, last_success_at: now, failures: 0, last_error: null, last_poll: { fetched: result.posts.length, inserted, filtered, unchanged } });
    await store.health(source.id, 'ok');
    return { source: source.id, status: 'ok', fetched: result.posts.length, inserted, filtered, unchanged };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    const failures = (state.failures ?? 0) + 1;
    const suspended = [400, 401, 403, 404, 409].includes(error.status);
    const delay = Math.max(error.retryAfter ?? 0, Math.min(3600000, interval * 2 ** Math.min(failures, 8)));
    const message = error instanceof SourceError ? error.message : 'Source request or item processing failed; checkpoint retained';
    await store.saveSourceState(source.id, { ...state, failures, suspended, next_poll_at: now + delay, last_error: message });
    await store.health(source.id, suspended ? 'suspended' : 'unavailable', message);
    return { source: source.id, status: suspended ? 'suspended' : 'unavailable', error: message, next_poll_at: now + delay };
  }
}
export async function pollSources(store, options = {}) {
  const results = [];
  for (const source of load('sources').sources.filter(s => s.enabled)) results.push(await pollSource(store, source, options));
  return results;
}
