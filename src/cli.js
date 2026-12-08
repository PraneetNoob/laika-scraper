import { Store } from './store.js';
import { ingest } from './pipeline.js';
import { generateQueries } from './filter.js';
import { pollSources } from './connectors.js';
import { publicIncident } from './privacy.js';
const command = process.argv[2];
if (command === 'queries') console.log([...generateQueries(Number(process.argv[3] ?? 0))].join('\n'));
else {
  const store = new Store(command === 'demo' ? ':memory:' : undefined);
  try {
    if (command === 'demo') {
      for (const text of ['dog hit by car near Sony World signal Koramangala Bengaluru', 'puppies dumped in dustbin, 5th cross Indiranagar 560038', 'stray cow injured Hebbal flyover Bengaluru', 'billi kho gayi Indiranagar Bangalore', 'nayi gaayagondide Bengaluru Hebbal']) {
        const result = ingest({ text, published_at: new Date().toISOString(), source: 'demo' }, store);
        console.log(JSON.stringify(result.accepted ? publicIncident(result.incident) : result));
      }
      console.log(JSON.stringify({ demo_incidents: store.list().length, dark_areas: store.coverage().dark_areas.length }));
    } else if (command === 'coverage') console.log(JSON.stringify(store.coverage(), null, 2));
    else if (command === 'poll') console.log(JSON.stringify(await pollSources(store), null, 2));
    else if (command === 'precision') console.log(JSON.stringify(store.precision(), null, 2));
    else throw new Error('Use demo, coverage, poll, precision or queries');
  } finally { store.close(); }
}
