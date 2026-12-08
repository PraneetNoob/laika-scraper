// Read-only live connector check. Does not persist or publish fetched text.
import { parseFeed, assertPublicURL } from '../src/connectors.js';
import { classify } from '../src/filter.js';
const url = await assertPublicURL(process.argv[2]);
const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'LaikaScraper/0.1 (+https://github.com/PraneetNoob/laika-scraper)' } });
if (!response.ok) throw new Error(`Source unavailable: HTTP ${response.status}`);
const body = await response.text();
if (body.length > 2_000_000) throw new Error('Feed too large');
const posts = parseFeed(body);
console.log(JSON.stringify({ source: url.hostname, http_status: response.status, dated_posts: posts.length, recent_posts: posts.filter(p => Date.now() - Date.parse(p.published_at) <= 14 * 86400000).length, candidates: posts.filter(p => classify(p).candidate).length, persisted: false }));
