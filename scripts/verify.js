import fs from 'node:fs';
import { validateConfig, load } from '../src/config.js';
import { classify } from '../src/filter.js';
const now = new Date();
const fixtures = JSON.parse(fs.readFileSync(new URL('../tests/fixtures/posts.json', import.meta.url), 'utf8'));
const accepted = fixtures.positive.filter(text => classify({ text, published_at: now.toISOString() }).candidate).length;
const rejected = fixtures.negative.filter(text => !classify({ text, published_at: now.toISOString() }).candidate).length;
const areas = load('areas_blr').areas;
const report = {
  ...validateConfig(),
  fixtures: { positive: fixtures.positive.length, accepted, recall: accepted / fixtures.positive.length, negative: fixtures.negative.length, rejected },
  geography: { wards: JSON.parse(fs.readFileSync('data/wards.geojson', 'utf8')).features.length, geocoded: areas.filter(a => a.lat != null).length, unresolved: areas.filter(a => a.lat == null).map(a => a.canonical_name), human_review_required: areas.filter(a => !a.verified).length },
  live_sources_enabled: load('sources').sources.filter(s => s.enabled).length,
  facebook_enabled: false,
  automatic_volunteer_alerts: false
};
console.log(JSON.stringify(report, null, 2));
if (report.fixtures.recall < .9 || rejected !== fixtures.negative.length || report.geography.wards !== 369) process.exitCode = 1;
