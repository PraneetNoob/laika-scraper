const $ = id => document.getElementById(id);
const element = (tag, text, className) => { const node = document.createElement(tag); node.textContent = text; if (className) node.className = className; return node; };
async function request(url, data) {
  const response = await fetch(url, data ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {});
  const result = await response.json(); if (!response.ok) throw new Error(result.error); return result;
}
async function refresh() {
  const [incidents, coverage] = await Promise.all([request('/api/incidents'), request('/api/coverage')]);
  $('count').textContent = incidents.length; $('pending').textContent = incidents.filter(i => i.status === 'pending').length; $('dark').textContent = coverage.dark_areas.length;
  $('areas').replaceChildren(...coverage.dark_areas.map(a => element('span', a.area, 'pill')));
  $('queue').replaceChildren();
  if (!incidents.length) $('queue').append(element('p', 'No signals yet. Share a report to start the review queue.'));
  for (const incident of incidents) {
    const card = element('article', '', 'incident');
    card.append(element('span', incident.classification.urgency, `pill ${incident.classification.urgency}`), element('p', incident.text), element('p', `${incident.geo.area_id ?? 'Location needs review'} / ${incident.classification.route} / ${incident.status}`), element('small', `${incident.classification.language} | ${incident.translation_status} | ${new Date(incident.published_at).toLocaleString()}`));
    if (incident.status === 'pending') for (const [label, confirmed] of [['Confirm', true], ['Reject', false]]) {
      const button = element('button', label, confirmed ? '' : 'secondary');
      button.addEventListener('click', async () => { try { await request(`/api/review/${incident.id}`, { confirmed }); await refresh(); } catch (e) { $('message').textContent = e.message; } }); card.append(button);
    }
    $('queue').append(card);
  }
}
$('when').value = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
$('intake').addEventListener('submit', async event => { event.preventDefault(); try {
  const result = await request('/api/intake', { text: $('text').value, published_at: new Date($('when').value).toISOString() });
  $('message').textContent = result.accepted ? result.inserted ? 'Added to human review. No alert sent.' : 'This exact signal is already recorded.' : `Filtered: ${result.classification.reason}`;
  await refresh();
} catch (error) { $('message').textContent = error.message; } });
refresh().catch(e => { $('message').textContent = e.message; });
