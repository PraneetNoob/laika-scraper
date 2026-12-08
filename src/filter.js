import { distance } from 'fastest-levenshtein';
import { load } from './config.js';
const kw = load('keywords');
const stop = load('stopwords');
export function normalize(text) {
  let value = String(text).normalize('NFKC').toLowerCase();
  for (const alias of kw.native_script_aliases) {
    const native = String.fromCodePoint(...alias.codepoints.split(' ').map(x => parseInt(x, 16)));
    value = value.replaceAll(native, ` ${alias.latin} `);
  }
  return value.replace(/(.)\1{2,}/g, '$1').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const contains = (text, term) => new RegExp(`(?:^| )${esc(normalize(term))}(?: |$)`, 'u').test(normalize(text));
const variant = s => normalize(s).replace(/aa/g, 'a').replace(/ee/g, 'i').replace(/oo/g, 'u').replace(/([tdk])h/g, '$1').replace(/w/g, 'v').replace(/([b-df-hj-np-tv-z])\1/g, '$1');
function compile(section) {
  return Object.entries(section).flatMap(([group, langs]) => Object.entries(langs).flatMap(([lang, spec]) => spec.terms.map(term => ({ group, lang, term, norm: normalize(term), regex: new RegExp(`(?:^| )${esc(normalize(term))}(?: |$)`, 'u') }))));
}
const animals = compile(kw.animals);
const situations = compile(kw.situations);
const critical = compile({ critical: kw.critical });
function match(entries, text, fuzzy = true) {
  const words = text.split(' ');
  return entries.filter(e => {
    if (e.regex.test(text)) return true;
    if (e.lang === 'en' || !fuzzy || e.norm.length < 5 || e.norm.includes(' ')) return false;
    return words.some(w => Math.abs(w.length - e.norm.length) <= 2 && (variant(w) === variant(e.norm) || 1 - distance(w, e.norm) / Math.max(w.length, e.norm.length) >= .85));
  }).map(({ group, lang, term }) => ({ group, lang, term }));
}
export function classify(post, { now = new Date(), placeHit = false, languageHint } = {}) {
  const text = normalize(`${post.text ?? ''} ${post.ocr_text ?? ''}`);
  const timestamp = new Date(post.updated_at ?? post.published_at);
  if (!Number.isFinite(timestamp.getTime())) return { candidate: false, reason: 'missing_or_invalid_timestamp' };
  if (timestamp > new Date(now.getTime() + 5 * 60_000)) return { candidate: false, reason: 'future_timestamp' };
  if (now - timestamp > 14 * 86400_000) return { candidate: false, reason: 'older_than_14_days' };
  const rejection = stop.reject.find(t => contains(text, t));
  if (rejection) return { candidate: false, reason: 'false_positive_or_commercial', rejection };
  const allowed = entries => languageHint === 'en' ? entries.filter(e => e.lang === 'en') : entries;
  const animalHits = match(allowed(animals), text).filter(h => !stop.ambiguous_animals.includes(h.term) && (h.term !== 'bitch' || contains(text, 'dog')));
  const situationHits = match(allowed(situations), text);
  const candidate = animalHits.length > 0 && (situationHits.length > 0 || placeHit);
  const reviewOnly = stop.review_only.some(t => contains(text, t));
  const low = stop.low_priority.some(t => contains(text, t));
  let urgency = match(allowed(critical), text).length && animalHits.length ? 'CRITICAL' : situationHits.some(h => h.group === 'injured') ? 'HIGH' : low ? 'LOW' : 'MEDIUM';
  if (post.reshare_count >= 3 && urgency !== 'CRITICAL') urgency = 'HIGH';
  const langs = new Set([...animalHits, ...situationHits].map(h => h.lang));
  const language = langs.size === 0 ? 'en' : langs.size === 1 ? [...langs][0] : langs.has('hi') && !langs.has('kn') ? 'hinglish' : langs.has('kn') && !langs.has('hi') ? 'kanglish' : 'mixed';
  const groups = new Set(animalHits.map(h => h.group));
  const route = groups.has('snakes') ? 'snake_rescuer' : groups.has('monkeys') || groups.has('wildlife') ? 'wildlife_specialist' : groups.has('birds') ? 'bird_wildlife_rehab' : groups.has('cattle') || groups.has('large_animals') ? 'large_animal_specialist' : 'general_rescue';
  return { candidate, reason: candidate ? 'animal_and_situation_or_place' : 'insufficient_signals', animal_hits: animalHits, situation_hits: situationHits, urgency, language, route, review_only: reviewOnly, requires_human_confirmation: true };
}
export function* generateQueries(offset = 0, limit = 20) {
  const areas = load('areas_blr').areas;
  const a = kw.animals.dogs.en.terms.slice(0, 6);
  const s = Object.values(kw.situations).map(g => g.en.terms[0]);
  for (let i = offset; i < offset + limit; i++) yield `"${s[i % s.length]} ${a[i % a.length]}" "${areas[Math.floor(i / s.length) % areas.length].canonical_name}" Bengaluru`;
}
