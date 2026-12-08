import fs from 'node:fs';
import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
import { load, ROOT } from './config.js';
import { normalize, contains } from './filter.js';
const config = load('areas_blr');
const wards = JSON.parse(fs.readFileSync(`${ROOT}/data/wards.geojson`, 'utf8'));
export function wardAt(lat, lon) {
  const f = wards.features.find(f => booleanPointInPolygon([lon, lat], f));
  return f ? { ward_id: `${f.properties.corporation_id}:${f.properties.ward_no}`, corporation_new: f.properties.corporation } : {};
}
export const haversine = (a, b) => {
  const r = Math.PI / 180, dlat = (b.lat - a.lat) * r, dlon = (b.lon - a.lon) * r;
  return 6371000 * 2 * Math.asin(Math.sqrt(Math.sin(dlat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dlon / 2) ** 2));
};
export function locate(post) {
  const text = `${post.text ?? ''} ${post.ocr_text ?? ''}`;
  const pincode = text.match(/\b(56\d{4})\b/)?.[1] ?? null;
  const matches = config.areas.flatMap(area => [area.canonical_name, ...area.aliases, ...area.nearest_landmarks].filter(alias => contains(text, alias)).map(alias => ({ area, alias }))).sort((a, b) => b.alias.length - a.alias.length);
  const outside = load('stopwords').outside_cities.find(city => contains(text, city));
  if (outside) return { city: 'OUT_OF_SCOPE', geo_confidence: .9, geo_method: null, lat: null, lon: null, area_id: null, pincode };
  const cityContext = /\b(bengaluru|bangalore|blr)\b/i.test(text) || Boolean(post.bengaluru_source) || Boolean(pincode?.startsWith('560')) || new Set(matches.map(m => m.area.area_id)).size > 1;
  const ambiguous = /^(domlur|hebbal|kothanur|hosahalli|yelahanka|jakkur)$/i;
  const match = matches.find(m => !ambiguous.test(m.area.canonical_name) || cityContext || /flyover|signal|metro|ttmc/i.test(m.alias));
  const base = { lat: null, lon: null, accuracy_m: null, geo_method: null, geo_confidence: 0, area_id: null, ward_id: null, zone_old: null, corporation_new: null, pincode, city: 'UNKNOWN' };
  const privateAddress = /\b(my|owner'?s?|finder'?s?)\s+(home|house|address|flat)\b/i.test(text);
  let pin = post.location;
  if (!pin) {
    const urls = text.match(/https:\/\/[^\s<>]+/g) ?? [];
    for (const raw of urls) try {
      const u = new URL(raw);
      if (!['maps.google.com', 'www.google.com', 'google.com'].includes(u.hostname)) continue;
      const coords = `${u.pathname} ${u.searchParams.get('q') ?? ''} ${u.searchParams.get('query') ?? ''}`.match(/@?(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/);
      if (coords) { pin = { lat: +coords[1], lon: +coords[2], method: 'maps_link' }; break; }
    } catch { /* Untrusted link is never fetched. */ }
  }
  if (pin && Number.isFinite(pin.lat) && Number.isFinite(pin.lon) && Math.abs(pin.lat) <= 90 && Math.abs(pin.lon) <= 180 && !privateAddress) {
    const ward = wardAt(pin.lat, pin.lon);
    const fringe = config.areas.find(a => a.city === 'FRINGE' && a.lat != null && haversine(a, pin) <= 10000);
    const nearest = config.areas.filter(a => a.lat != null).sort((a, b) => haversine(a, pin) - haversine(b, pin))[0];
    return { ...base, lat: pin.lat, lon: pin.lon, ...ward, geo_method: pin.method === 'maps_link' ? 'maps_link' : 'pin', geo_confidence: .95, accuracy_m: 30, area_id: nearest && haversine(nearest, pin) < 3000 ? nearest.area_id : null, zone_old: nearest?.zone_old ?? null, city: ward.ward_id ? 'Bengaluru' : fringe ? 'FRINGE' : 'OUT_OF_SCOPE' };
  }
  const area = match?.area;
  if (area) return { ...base, ...Object.fromEntries(['lat', 'lon', 'ward_id', 'zone_old', 'corporation_new', 'city', 'area_id'].map(k => [k, area[k]])), accuracy_m: area.radius_m, geo_method: 'gazetteer', geo_confidence: area.lat == null ? .4 : privateAddress ? .7 : .8, pincode: pincode ?? area.pincodes[0] ?? null, approximate: true };
  if (post.source_area_id) {
    const prior = config.areas.find(a => a.area_id === post.source_area_id);
    if (prior) return { ...base, lat: prior.lat, lon: prior.lon, area_id: prior.area_id, city: prior.city, geo_method: 'source_prior', geo_confidence: .4, approximate: true };
  }
  return base;
}
