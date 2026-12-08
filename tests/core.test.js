import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { validateConfig, load } from '../src/config.js';
import { classify, normalize, generateQueries } from '../src/filter.js';
import { locate, haversine, wardAt } from '../src/geo.js';
import { redact, sanitizeImage, publicIncident } from '../src/privacy.js';
import { Store } from '../src/store.js';
import { ingest, lostFoundMatches } from '../src/pipeline.js';
import { parseFeed, privateIP, assertPublicURL } from '../src/connectors.js';
import { createServer } from '../src/server.js';
const now = new Date('2026-12-08T12:00:00Z');
const post = text => ({ text, published_at: now.toISOString() });
test('editable configuration has unique entries and complete language groups', () => {
  assert.ok(validateConfig().areas >= 200);
  for (const langs of Object.values(load('keywords').animals)) for (const lang of ['hi', 'kn']) assert.equal(langs[lang].verified, false);
});
test('invented multilingual fixtures exceed 90% recall and reject false positives', () => {
  const fixtures = JSON.parse(fs.readFileSync(new URL('fixtures/posts.json', import.meta.url), 'utf8'));
  assert.ok(fixtures.positive.length >= 60);
  const missed = fixtures.positive.filter(text => !classify(post(text), { now }).candidate);
  assert.ok(missed.length / fixtures.positive.length <= .1, `Missed ${missed.length}: ${missed.join('; ')}`);
  for (const text of fixtures.negative) assert.equal(classify(post(text), { now }).candidate, false, text);
});
test('word boundaries, urgency, commercial content, ambiguity and recency', () => {
  assert.equal(classify(post('location urgent help Bengaluru'), { now, placeHit: true }).candidate, false);
  assert.equal(classify(post('dog hit by car Bengaluru'), { now }).urgency, 'CRITICAL');
  assert.equal(classify(post('cat foster needed Bengaluru'), { now }).urgency, 'LOW');
  assert.equal(classify({ ...post('dog injured'), published_at: '2025-01-01' }, { now }).reason, 'older_than_14_days');
  assert.equal(classify({ ...post('dog injured'), published_at: 'not-a-date' }, { now }).candidate, false);
  assert.equal(classify({ ...post('dog injured'), published_at: '2027-01-01' }, { now }).candidate, false);
  assert.equal(classify(post('dog injured politics Bengaluru'), { now }).review_only, true);
  assert.equal(classify(post('prani sahaya Bengaluru'), { now }).route, 'general_rescue');
  assert.equal(classify(post('ghoda ghayal Bengaluru'), { now }).route, 'large_animal_specialist');
  assert.equal(locate(post('Domlur')).area_id, null);
  assert.equal(locate({ ...post('Domlur'), bengaluru_source: true }).area_id, 'domlur');
});
test('required Bengaluru geotagging examples resolve against downloaded polygons', () => {
  const koramangala = locate(post('dog hit by car near Sony World signal Koramangala'));
  assert.equal(koramangala.area_id, 'koramangala');
  assert.ok(koramangala.lat != null, 'Koramangala is not geocoded');
  assert.ok(haversine(koramangala, { lat: 12.9345, lon: 77.6266 }) < 1500);
  const indiranagar = locate(post('puppies dumped in dustbin, 5th cross Indiranagar 560038'));
  assert.equal(indiranagar.area_id, 'indiranagar'); assert.equal(indiranagar.pincode, '560038');
  const hebbal = locate(post('stray cow injured Hebbal flyover'));
  assert.equal(hebbal.area_id, 'hebbal'); assert.equal(hebbal.corporation_new, 'North');
  assert.equal(locate(post('dog injured Hyderabad')).city, 'OUT_OF_SCOPE');
  assert.equal(locate({ ...post('dog injured'), location: { lat: 17.385, lon: 78.4867 } }).city, 'OUT_OF_SCOPE');
  assert.ok(wardAt(12.9345, 77.6266).ward_id);
});
test('maps links, source priors and private addresses follow location rules', () => {
  const mapped = locate(post('dog injured https://maps.google.com/?q=12.9345,77.6266'));
  assert.equal(mapped.geo_method, 'maps_link');
  const pin = locate({ ...post('dog injured'), location: { lat: 12.9345, lon: 77.6266, private_address: 'must not persist' } });
  assert.equal(pin.private_address, undefined);
  assert.equal(locate({ ...post('dog injured'), source_area_id: 'koramangala' }).geo_confidence, .4);
  const privatePost = locate(post('dog injured at my home Koramangala Bengaluru https://maps.google.com/?q=12.9345,77.6266'));
  assert.equal(privatePost.geo_method, 'gazetteer');
});
test('native scripts are matched through glossed aliases and variant matching works', () => {
  assert.equal(classify(post('\u0915\u0941\u0924\u094d\u0924\u093e \u0918\u093e\u092f\u0932 Bengaluru'), { now }).candidate, true);
  assert.equal(classify(post('\u0ca8\u0cbe\u0caf\u0cbf \u0cb8\u0cb9\u0cbe\u0caf Bengaluru'), { now }).candidate, true);
  assert.equal(classify(post('naayi gaayagondide Bengaluru'), { now }).candidate, true);
  assert.equal(normalize('pleaseee help!!'), 'please help');
  assert.equal([...generateQueries(0, 7)].length, 7);
});
test('stored images contain no EXIF including GPS tags', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'laika-image-'));
  try {
    const input = path.join(directory, 'input.jpg'), output = path.join(directory, 'clean.jpg');
    await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } }).withExif({ IFD0: { Artist: 'test' }, IFD2: { GPSLatitudeRef: 'N', GPSLatitude: '12/1 56/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '77/1 37/1 0/1' } }).jpeg().toFile(input);
    assert.ok((await sharp(input).metadata()).exif);
    await sanitizeImage(input, output);
    assert.equal((await sharp(output).metadata()).exif, undefined);
  } finally { fs.rmSync(directory, { recursive: true }); }
});
test('privacy removes contacts, private addresses and precise public locations', () => {
  assert.ok(!redact('call 9876543210 or x@example.com').includes('9876543210'));
  assert.ok(!redact('my address is 10 Example Lane').includes('Example'));
  const safe = publicIncident({ geo: { lat: 12.934567, lon: 77.626789, accuracy_m: 20 }, source_url: 'sensitive', text: 'safe' });
  assert.equal(safe.geo.lat, 12.935); assert.equal(safe.source_url, undefined);
});
test('intake is idempotent, duplicate suggestions require humans, feedback drives precision', () => {
  const store = new Store(':memory:');
  try {
    const p = post('dog injured Koramangala Bengaluru');
    const first = ingest(p, store, { now });
    assert.equal(first.accepted, true); assert.equal(ingest(p, store, { now }).inserted, false);
    const second = ingest(post('dog injured near Koramangala Bengaluru'), store, { now });
    assert.ok(second.incident.candidate_duplicates.includes(first.id));
    assert.equal(store.review(first.id, true, now).alert_sent, false);
    store.review(first.id, false, now);
    assert.equal(store.precision().worst[0].precision, 0);
    assert.equal(store.coverage(now).dark_areas.length, load('areas_blr').areas.length);
    assert.throws(() => store.review('absent', true));
    ingest(post('cat lost Koramangala Bengaluru'), store, { now });
    ingest(post('cat found Koramangala Bengaluru'), store, { now });
    assert.ok(lostFoundMatches(store).length >= 1);
  } finally { store.close(); }
});
test('feed parsing accepts RSS/Atom, skips unknown times and blocks XML entities', () => {
  const rows = parseFeed('<rss><channel><item><title>Dog injured</title><pubDate>Tue, 08 Dec 2026 10:00:00 GMT</pubDate></item><item><title>No date</title></item></channel></rss>');
  assert.equal(rows.length, 1); assert.match(rows[0].text, /Dog injured/);
  assert.equal(parseFeed('<feed><entry><title>Cat lost</title><updated>2026-12-08T12:00:00Z</updated></entry></feed>').length, 1);
  assert.throws(() => parseFeed('<!DOCTYPE foo><rss/>'));
  assert.ok(privateIP('127.0.0.1')); assert.ok(privateIP('::1')); assert.ok(privateIP('169.254.169.254'));
});
test('source validation rejects unsafe URLs without making requests', async () => {
  await assert.rejects(assertPublicURL('http://example.com/feed'));
  await assert.rejects(assertPublicURL('https://127.0.0.1/feed'));
  await assert.rejects(assertPublicURL('https://user:password@example.com/feed'));
});
test('HTTP intake, review, coverage, origin protection and validation work together', async () => {
  const store = new Store(':memory:'), server = createServer(store);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${url}/health`)).status, 200);
    const response = await fetch(`${url}/api/intake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'dog injured Koramangala Bengaluru', published_at: new Date().toISOString() }) });
    const result = await response.json(); assert.equal(result.accepted, true);
    const review = await fetch(`${url}/api/review/${result.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed: true }) });
    assert.equal((await review.json()).status, 'confirmed');
    assert.equal((await (await fetch(`${url}/api/incidents`)).json()).length, 1);
    assert.ok((await (await fetch(`${url}/api/coverage`)).json()).dark_areas.length);
    const forbidden = await fetch(`${url}/api/intake`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.example' }, body: '{}' });
    assert.equal(forbidden.status, 403);
  } finally { await new Promise(resolve => server.close(resolve)); store.close(); }
});
