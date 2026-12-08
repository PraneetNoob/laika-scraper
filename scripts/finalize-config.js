import fs from 'node:fs';
import YAML from 'yaml';
const path = 'config/keywords.yml';
const kw = YAML.parse(fs.readFileSync(path, 'utf8'));
// Correct the brief's combined native-language rows into semantic routing groups.
const nativeGroups = {
  generic: { hi: ['awara', 'aawara', 'awaara', 'lawaris', 'lawaaris', 'jaanwar', 'janwar', 'pashu', 'bezubaan', 'bezuban', 'maasoom', 'masum'], kn: ['prani', 'pranigalu', 'mooka prani', 'mookaprani', 'bidi prani', 'bidi pranigalu'] },
  other: { hi: ['gilehri', 'nevla', 'chhipkali', 'kachua', 'kachhua', 'mendhak'], kn: ['alilu', 'mungisi', 'uduma', 'aame', 'ame', 'kappe', 'hulu'] },
  large_animals: { hi: ['ghoda', 'ghodi', 'gadha', 'gadhe', 'hathi', 'oont', 'khacchar'], kn: ['kudure', 'katte', 'aane'] },
  wildlife: { hi: ['hiran', 'bhediya', 'lomdi', 'suar', 'sooar'], kn: ['kaadu pranigalu', 'chirathe', 'nari', 'kadu hundi', 'hundi'] },
  small_pets: { hi: ['khargosh', 'machhli', 'machli', 'hamster', 'guinea pig'], kn: ['mola', 'meenu', 'hamster', 'guinea pig'] }
};
for (const [group, langs] of Object.entries(nativeGroups)) for (const [lang, terms] of Object.entries(langs)) kw.animals[group][lang] = { verified: false, terms };
kw.animals.large_animals.en.terms = kw.animals.large_animals.en.terms.filter(t => !/[()]/.test(t));
for (const t of ['horse', 'pony', 'donkey', 'mule', 'camel', 'elephant']) if (!kw.animals.large_animals.en.terms.includes(t)) kw.animals.large_animals.en.terms.push(t);
for (const [lang, terms] of Object.entries({ en: ['snake in house', 'snake in bathroom', 'snake in bike'], hi: ['ghar mein saanp'], kn: ['mane alli haavu', 'haavu bandide', 'haavu sikkide'] })) {
  for (const term of terms) if (!kw.situations.trapped[lang].terms.includes(term)) kw.situations.trapped[lang].terms.push(term);
}
fs.writeFileSync(path, YAML.stringify(kw));
// Preserve polygon source geometry to 6 decimal places (about 0.11 m precision).
for (const file of ['data/wards.geojson', 'data/wards-legacy.geojson']) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const round = value => Array.isArray(value) ? value.map(round) : typeof value === 'number' ? +value.toFixed(6) : value;
  for (const feature of data.features) feature.geometry.coordinates = round(feature.geometry.coordinates);
  fs.writeFileSync(file, JSON.stringify(data));
}
