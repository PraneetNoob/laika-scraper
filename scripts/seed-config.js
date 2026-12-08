// One-time import of the owner's addendum. Runtime uses only editable YAML files.
import fs from 'node:fs';
import YAML from 'yaml';
const brief = fs.readFileSync(process.argv[2], 'utf8').replace(/\r/g, '');
fs.mkdirSync('config', { recursive: true });
const write = (name, data) => fs.writeFileSync(`config/${name}.yml`, YAML.stringify(data));
const split = s => [...new Set(s.split(',').map(t => t.trim().replace(/\s*\([^)]*\)/g, '').toLowerCase()).filter(Boolean))];
const animalText = brief.split('----- 1A. ANIMAL terms -----')[1].split('Spelling variants')[0];
const headings = ['ENGLISH', 'HINDI / HINGLISH (Latin script)', 'KANNADA / KANGLISH (Latin script)'];
const languages = ['en', 'hi', 'kn'];
const groups = ['dogs', 'cats', 'cattle', 'birds', 'monkeys', 'snakes', 'other', 'large_animals', 'wildlife', 'small_pets', 'generic'];
const keywords = { animals: {}, situations: {}, critical: {}, variants: ['aa/a', 'ee/i', 'oo/u', 'th/t', 'dh/d', 'kh/k', 'v/w'], native_script_aliases: [] };
for (let i = 0; i < headings.length; i++) {
  const section = animalText.split(headings[i] + '\n')[1].split(i < 2 ? headings[i + 1] : '\u0000')[0];
  const lines = section.split('\n').map(s => s.trim()).filter(Boolean);
  for (let n = 0; n < lines.length; n++) {
    const group = groups[n] ?? 'generic';
    keywords.animals[group] ??= {};
    keywords.animals[group][languages[i]] = { verified: i === 0, terms: split(lines[n]) };
  }
}
// The brief groups some less common species together in Hindi/Kannada.
// Preserve those terms and expose pending native-speaker review explicitly.
for (const group of Object.values(keywords.animals)) for (const lang of languages) {
  group[lang] ??= { verified: false, terms: lang === 'hi' ? ['jaanwar'] : ['prani'] };
}
const sit = brief.split('----- 1B. SITUATION terms -----')[1].split('SPECIAL (high priority')[0];
const names = ['injured', 'lost', 'found', 'trapped'];
const sections = sit.split(/\n(?=INJURED \/|LOST \/|FOUND \/|TRAPPED \/)/).filter(s => /ENGLISH:/.test(s));
sections.forEach((section, i) => {
  keywords.situations[names[i]] = {};
  ['ENGLISH:', 'HINDI/HINGLISH:', 'KANNADA/KANGLISH:'].forEach((h, j, all) => {
    keywords.situations[names[i]][languages[j]] = { verified: j === 0, terms: split(section.split(h)[1].split(all[j + 1] ?? '\u0000')[0].trim()) };
  });
});
keywords.critical = {
  en: { verified: true, terms: split('trapped, drowning, hit by, bleeding, maggots, poison, poisoned, newborn, new born, dumped, thrown in dustbin, electrocuted') },
  hi: { verified: false, terms: split('khoon, zeher, zehar khilaya, keede pad gaye, fenk diya, kachre mein, dub raha, phans gaya, fasa') },
  kn: { verified: false, terms: split('rakta, vishakodi, sikkikondide, kasada tottiyalli, baaviyalli bidde') }
};
// Escapes keep configuration readable in Latin script; each alias has an English gloss.
keywords.native_script_aliases = [
  { codepoints: '0915 0941 0924 094d 0924 093e', latin: 'kutta', english: 'dog', language: 'hi', verified: false },
  { codepoints: '092c 093f 0932 094d 0932 0940', latin: 'billi', english: 'cat', language: 'hi', verified: false },
  { codepoints: '0918 093e 092f 0932', latin: 'ghayal', english: 'injured', language: 'hi', verified: false },
  { codepoints: '092e 0926 0926', latin: 'madad', english: 'help', language: 'hi', verified: false },
  { codepoints: '0ca8 0cbe 0caf 0cbf', latin: 'nayi', english: 'dog', language: 'kn', verified: false },
  { codepoints: '0cac 0cc6 0c95 0ccd 0c95 0cc1', latin: 'bekku', english: 'cat', language: 'kn', verified: false },
  { codepoints: '0c97 0cbe 0caf', latin: 'gaaya', english: 'wound', language: 'kn', verified: false },
  { codepoints: '0cb8 0cb9 0cbe 0caf', latin: 'sahaya', english: 'help', language: 'kn', verified: false }
];
write('keywords', keywords);
write('stopwords', {
  reject: split('hot dog, hot dogs, dogfight, dog walker job, dog food sale, dog training class, sick as a dog, cat exam, cat preparation, cat 6 cable, caterpillar machinery, cat machinery, cat walk, monkey patching, monkey business, python programming, python developer, python job, pets allowed, pet shop, pet products, pet spa, grooming, boarding, for sale, kennel club registered, buy puppies, meme, joke'),
  review_only: split('politics, communal, election, religious, community name'),
  ambiguous_animals: split('lab, pom, sand, hosa, kid'),
  low_priority: split('adoption, adopt, foster, rehome, awareness, up for adoption, dattu, god lena'),
  outside_cities: split('mysuru, mysore, hyderabad, chennai, delhi, mumbai, pune')
});
const rawAreas = brief.split('CENTRAL (CBD and nearby)')[1].split('LANDMARK-STYLE MENTIONS')[0];
const areas = new Map();
let cluster = 'CENTRAL';
for (const line of rawAreas.split('\n')) {
  if (['NORTH', 'EAST', 'SOUTH', 'WEST'].includes(line.trim())) { cluster = line.trim(); continue; }
  for (const raw of line.split(',').map(s => s.trim()).filter(Boolean)) {
    const clean = raw.replace(/\s*\([^)]*\)/g, '').trim();
    const id = clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, '');
    if (areas.has(id)) continue;
    areas.set(id, { area_id: id, canonical_name: clean, aliases: [raw, ...(raw.match(/\(([^)]+)\)/)?.[1] ? [raw.match(/\(([^)]+)\)/)[1]] : [])].filter(x => x !== clean), cluster, zone_old: null, corporation_new: null, ward_id: null, lat: null, lon: null, pincodes: [], radius_m: 1500, nearest_landmarks: [], city: /^(Anekal|Attibele|Devanahalli|Bidadi|Hoskote|Nelamangala|Kengeri Satellite Town)/i.test(clean) ? 'FRINGE' : 'Bengaluru', verified: false, geocode_status: 'pending' });
  }
}
const aliases = { koramangala: ['Sony World signal', 'Sony World'], hebbal: ['Hebbal flyover'], indiranagar: ['Indira Nagar'], ulsoor: ['Halasuru'], 'frazer-town': ['Fraser Town'], 'rajarajeshwari-nagar': ['RR Nagar'], 'kr-puram': ['Krishnarajapura'], mahadevapura: ['Mahadevpura'] };
for (const [id, more] of Object.entries(aliases)) if (areas.has(id)) areas.get(id).aliases.push(...more);
for (const name of ['Hosakote', 'Nelamangala', 'Doddaballapur', 'Ramanagara road', 'Sarjapur outskirts', 'Hoskote road']) {
  const id = name.toLowerCase().replaceAll(' ', '-');
  if (!areas.has(id)) areas.set(id, { ...areas.get('anekal'), area_id: id, canonical_name: name, aliases: [], city: 'FRINGE' });
}
write('areas_blr', { verification_date: '2026-12-08', administrative_status: 'OpenCity and government notifications mirrored by OpenCity; direct official host unavailable', corporation_ward_counts: { Central: 63, East: 50, North: 72, South: 72, West: 112 }, ward_count: 369, boundary_source: 'https://kaun.city/bengaluru-gba-369.geojson', upstream_source: 'https://data.opencity.in/dataset/gba-wards-delimitation-2025', old_zones: ['Bommanahalli', 'Dasarahalli', 'East', 'Mahadevapura', 'Rajarajeshwari Nagar', 'South', 'West', 'Yelahanka'], areas: [...areas.values()] });
write('sources', { sources: [], note: 'Add permission-appropriate public RSS/Atom feeds. No source is assumed active until a successful poll.' });
console.log(`Imported ${areas.size} areas and ${Object.keys(keywords.animals).length} animal groups.`);
