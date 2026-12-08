import { XMLParser } from 'fast-xml-parser';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { load } from './config.js';
import { ingest } from './pipeline.js';
const parser = new XMLParser({ ignoreAttributes: false, processEntities: false });
export function parseFeed(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('DTD and entities are not allowed');
  const doc = parser.parse(xml);
  const items = doc.rss?.channel?.item ?? doc.feed?.entry ?? [];
  return (Array.isArray(items) ? items : [items]).map(i => ({ text: `${typeof i.title === 'string' ? i.title : i.title?.['#text'] ?? ''} ${typeof i.description === 'string' ? i.description : typeof i.summary === 'string' ? i.summary : ''}`.replace(/<[^>]*>/g, ' '), published_at: i.pubDate ?? i.published ?? i.updated, source_url: typeof i.link === 'string' ? i.link : i.link?.['@_href'] })).filter(i => Number.isFinite(Date.parse(i.published_at))).map(i => ({ ...i, published_at: new Date(i.published_at).toISOString() }));
}
export function privateIP(ip) {
  if (ip.includes(':')) return !/^2[0-9a-f]{3}:/i.test(ip); // IPv6 global unicast only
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
export async function pollSources(store, { fetcher = fetch } = {}) {
  const results = [];
  for (const source of load('sources').sources.filter(s => s.enabled)) {
    try {
      if (source.type !== 'rss' || source.permission !== 'public_feed') throw new Error('Source requires a permission-appropriate connector');
      const url = await assertPublicURL(source.url);
      const response = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'LaikaScraper/0.1 (+https://github.com/PraneetNoob/laika-scraper)' } });
      if (!response.ok) throw new Error(`Source unavailable: HTTP ${response.status}; no retries or bypass`);
      const reader = response.body.getReader(); let size = 0; const chunks = [];
      while (true) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > 2_000_000) { await reader.cancel(); throw new Error('Feed too large'); } chunks.push(Buffer.from(value)); }
      const posts = parseFeed(Buffer.concat(chunks).toString('utf8'));
      const accepted = posts.slice(0, 100).map(p => ingest({ ...p, source: source.id, bengaluru_source: Boolean(source.bengaluru_source), source_area_id: source.area_id }, store)).filter(r => r.accepted).length;
      store.health(source.id, 'ok'); results.push({ source: source.id, posts: posts.length, accepted });
    } catch (error) { store.health(source.id, 'unavailable', error.message); results.push({ source: source.id, status: 'unavailable', error: error.message }); }
    await new Promise(r => setTimeout(r, 1100));
  }
  return results;
}
