import { createHash } from 'node:crypto';
import { classify, normalize } from './filter.js';
import { locate, haversine } from './geo.js';
import { redact } from './privacy.js';
export function prepareIncident(post, existing = [], options = {}) {
  if (typeof post.text !== 'string' || post.text.length > 20000 || (post.ocr_text?.length ?? 0) > 20000) throw new Error('Text must be a string of at most 20000 characters');
  const geo = locate(post);
  const classification = classify(post, { ...options, languageHint: post.language_hint, placeHit: Boolean(geo.area_id) });
  if (!classification.candidate) return { accepted: false, classification };
  const species = classification.animal_hits[0]?.group;
  const text = redact(post.text);
  // Stable provider identities keep edits and timestamp formatting from creating a new case.
  const identity = post.source_item_id ? `${post.source ?? 'manual'}|${post.source_item_id}` : `${normalize(text)}|${new Date(post.published_at).toISOString()}|${post.source ?? 'manual'}`;
  const id = createHash('sha256').update(identity).digest('hex').slice(0, 24);
  const incident = { id, text, ocr_text: post.ocr_text ? redact(post.ocr_text) : null, published_at: new Date(post.published_at).toISOString(), source: post.source ?? 'manual', geo, classification, species, translation_en: classification.language === 'en' ? text : null, translation_status: classification.language === 'en' ? 'original_english' : 'human_translation_required', alert_eligible: ['Bengaluru', 'FRINGE'].includes(geo.city) && geo.geo_confidence >= .7 && !classification.review_only, candidate_duplicates: [] };
  if (post.source_url) try {
    const url = new URL(post.source_url);
    if (url.protocol === 'https:' && !url.username && !url.password && !/maps\./.test(url.hostname)) incident.source_url = `${url.origin}${url.pathname}`.slice(0, 1000);
  } catch { /* Invalid source references are not persisted. */ }
  incident.timestamp_estimated = Boolean(post.timestamp_estimated);
  for (const other of existing) {
    if (other.species !== species || geo.lat == null || other.geo.lat == null) continue;
    const hours = Math.abs(Date.parse(other.published_at) - Date.parse(incident.published_at)) / 3600000;
    const meters = haversine(other.geo, geo);
    const words = new Set(normalize(text).split(' ')), oldWords = new Set(normalize(other.text).split(' '));
    const similarity = [...words].filter(w => oldWords.has(w)).length / new Set([...words, ...oldWords]).size;
    if (meters <= 500 && hours <= 24 && similarity >= .5) incident.candidate_duplicates.push(other.id);
  }
  return { accepted: true, incident };
}
export function ingest(post, store, options = {}) {
  const result = prepareIncident(post, store.list(), options);
  return result.accepted ? { ...result, ...store.add(result.incident) } : result;
}
export async function ingestAsync(post, store, options = {}) {
  const initial = prepareIncident(post, [], options);
  if (!initial.accepted) return initial;
  const result = prepareIncident(post, await store.list(), options);
  return result.accepted ? { ...result, ...await store.add(result.incident) } : result;
}
export function lostFoundMatches(store) {
  const rows = store.list().filter(i => i.geo.lat != null && i.status !== 'rejected');
  return rows.flatMap(lost => lost.classification.situation_hits.some(h => h.group === 'lost') ? rows.filter(found => found.id !== lost.id && found.species === lost.species && found.classification.situation_hits.some(h => h.group === 'found') && Math.abs(Date.parse(lost.published_at) - Date.parse(found.published_at)) <= 14 * 86400_000 && haversine(lost.geo, found.geo) <= 3000).map(found => ({ lost: lost.id, found: found.id, score: +(1 - haversine(lost.geo, found.geo) / 6000).toFixed(2), requires_human_confirmation: true })) : []);
}
