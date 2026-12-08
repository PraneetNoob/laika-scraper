import fs from 'node:fs';
import YAML from 'yaml';
import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
const path = 'config/areas_blr.yml';
const config = YAML.parse(fs.readFileSync(path, 'utf8'));
const wards = JSON.parse(fs.readFileSync('data/wards.geojson', 'utf8'));
for (const feature of wards.features) for (const key of Object.keys(feature.properties)) {
  if (key.endsWith('_kn')) delete feature.properties[key];
}
fs.writeFileSync('data/wards.geojson', JSON.stringify(wards));
const save = () => fs.writeFileSync(path, YAML.stringify(config));
let ok = 0;
const priority = ['koramangala', 'indiranagar', 'hebbal', 'domlur', 'anekal', 'whitefield'];
const queue = [...config.areas].sort((a, b) => (priority.includes(a.area_id) ? priority.indexOf(a.area_id) : 1000) - (priority.includes(b.area_id) ? priority.indexOf(b.area_id) : 1000));
for (const area of queue) {
  if (area.geocode_status === 'geocoded') { ok++; continue; }
  try {
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.searchParams.set('q', `${area.canonical_name}, Bengaluru, India`);
    url.searchParams.set('format', 'jsonv2'); url.searchParams.set('addressdetails', '1'); url.searchParams.set('countrycodes', 'in'); url.searchParams.set('limit', '3');
    const response = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'LaikaScraper/0.1 (+https://github.com/PraneetNoob/laika-scraper)' } });
    if ([403, 429].includes(response.status)) { console.log('Geocoder unavailable or quota reached; stopped.'); break; }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const match = data.find(f => {
      const lon = +f.lon, lat = +f.lat;
      return lat > 12.6 && lat < 13.5 && lon > 77.1 && lon < 78.1;
    });
    if (match) {
      area.lon = +match.lon; area.lat = +match.lat;
      area.pincodes = String(match.address?.postcode ?? '').split(';').filter(x => /^56\d{4}$/.test(x));
      area.geocode_status = 'geocoded'; area.geocode_source = 'Nominatim / OpenStreetMap';
      area.geocode_label = match.name;
      const ward = wards.features.find(f => booleanPointInPolygon([area.lon, area.lat], f));
      if (ward) { area.ward_id = `${ward.properties.corporation_id}:${ward.properties.ward_no}`; area.corporation_new = ward.properties.corporation; }
      ok++;
    } else area.geocode_status = 'needs_review';
  } catch { area.geocode_status = 'unavailable'; }
  save();
  if (config.areas.indexOf(area) % 20 === 0) console.log(`${ok} geocoded; ${config.areas.indexOf(area) + 1}/${config.areas.length} attempted`);
  await new Promise(r => setTimeout(r, 1100));
}
save(); console.log(`${ok}/${config.areas.length} geocoded. All require human review.`);
