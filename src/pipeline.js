import { createHash } from 'node:crypto';
import { classify, normalize } from './filter.js';
import { locate, haversine } from './geo.js';
import { redact } from './privacy.js';
export function ingest(post, store, options = {}) {
  if (typeof post.text !== 'string' || post.text.length > 20000 || (post.ocr_text?.length ?? 0) > 20000) throw new Error('Text must be a string of at most 20000 characters');
  const geo = locate(post);
  const classification = classify(post, { ...options, placeHit: Boolean(geo.area_id) });
  if (!classification.candidate) return { accepted: false, classification };
  const species = classification.animal_hits[0]?.group;
  const text = redact(post.text);
  const id = createHash('sha256').update(`${normalize(text)}|${post.published_at}|${post.source ?? 'manual'}`).digest('hex').slice(0, 24);
  const incident = { id, text, ocr_text: post.ocr_text ? redact(post.ocr_text) : null, published_at: new Date(post.published_at).toISOString(), source: post.source ?? 'manual', geo, classification, species, translation_en: classification.language === 'en' ? text : null, translation_status: classification.language === 'en' ? 'original_english' : 'human_translation_required', alert_eligible: ['Bengaluru', 'FRINGE'].includes(geo.city) && geo.geo_confidence >= .7 && !classification.review_only, candidate_duplicates: [] };
  for (const other of store.list()) {
    if (other.species !== species || geo.lat == null || other.geo.lat == null) continue;
    const hours = Math.abs(Date.parse(other.published_at) - Date.parse(incident.published_at)) / 3600000;
    const meters = haversine(other.geo, geo);
    const words = new Set(normalize(text).split(' ')), oldWords = new Set(normalize(other.text).split(' '));
    const similarity = [...words].filter(w => oldWords.has(w)).length / new Set([...words, ...oldWords]).size;
    if (meters <= 500 && hours <= 24 && similarity >= .5) incident.candidate_duplicates.push(other.id);
  }
  const result = store.add(incident);
  return { accepted: true, ...result, incident };
}
export function lostFoundMatches(store) {
  const rows = store.list().filter(i => i.geo.lat != null && i.status !== 'rejected');
  return rows.flatMap(lost => lost.classification.situation_hits.some(h => h.group === 'lost') ? rows.filter(found => found.id !== lost.id && found.species === lost.species && found.classification.situation_hits.some(h => h.group === 'found') && Math.abs(Date.parse(lost.published_at) - Date.parse(found.published_at)) <= 14 * 86400_000 && haversine(lost.geo, found.geo) <= 3000).map(found => ({ lost: lost.id, found: found.id, score: +(1 - haversine(lost.geo, found.geo) / 6000).toFixed(2), requires_human_confirmation: true })) : []);
}
