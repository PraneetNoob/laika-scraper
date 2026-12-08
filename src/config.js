import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export function load(name) { return YAML.parse(fs.readFileSync(`${ROOT}/config/${name}.yml`, 'utf8')); }
export function validateConfig() {
  const keywords = load('keywords');
  for (const section of ['animals', 'situations']) for (const [group, langs] of Object.entries(keywords[section])) {
    for (const lang of ['en', 'hi', 'kn']) {
      const spec = langs[lang];
      if (!spec?.terms?.length || spec.terms.some(t => !t.trim())) throw new Error(`Empty ${section}.${group}.${lang}`);
      if (new Set(spec.terms).size !== spec.terms.length) throw new Error(`Duplicate ${group}.${lang}`);
      if (lang !== 'en' && typeof spec.verified !== 'boolean') throw new Error(`Missing verification: ${group}`);
    }
  }
  const areas = load('areas_blr').areas;
  if (new Set(areas.map(a => a.area_id)).size !== areas.length) throw new Error('Duplicate area IDs');
  for (const a of areas) if (!a.canonical_name || !Array.isArray(a.aliases)) throw new Error('Invalid area');
  for (const [key, list] of Object.entries(load('stopwords'))) {
    if (!list.length || new Set(list).size !== list.length) throw new Error(`Invalid stopword list: ${key}`);
  }
  return { areas: areas.length, animal_groups: Object.keys(keywords.animals).length, situation_groups: Object.keys(keywords.situations).length };
}
