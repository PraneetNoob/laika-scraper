import { caseEvent } from './events.js';
export class SupabaseStore {
  constructor({ url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY, fetcher = fetch } = {}) {
    if (!url || !key) throw new Error('Supabase URL and server-side key are required');
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) throw new Error('Use the Supabase project HTTPS origin');
    this.url = parsed.origin; this.key = key; this.fetcher = fetcher;
  }
  async request(route, { method = 'GET', data, prefer } = {}) {
    let response;
    try { response = await this.fetcher(`${this.url}/rest/v1/${route}`, { method, redirect: 'manual', signal: AbortSignal.timeout(15000), headers: { apikey: this.key, Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) }); }
    catch { throw new Error('Supabase state request failed'); }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`Supabase state HTTP ${response.status}`); }
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }
  rpc(name, data) { return this.request(`rpc/${name}`, { method: 'POST', data }); }
  async add(incident) {
    const inserted = await this.rpc('laika_save_case', { p_data: incident, p_payload: JSON.stringify(caseEvent(incident)) });
    return { inserted, id: incident.id };
  }
  async list() { return (await this.request(`laika_incidents?select=data&published_at=gte.${encodeURIComponent(new Date(Date.now() - 86400000).toISOString())}&order=published_at.desc&limit=200`)).map(r => r.data); }
  async sourceState(id) { return (await this.request(`laika_source_state?id=eq.${encodeURIComponent(id)}&select=data`))[0]?.data ?? {}; }
  async saveSourceState(id, data) { await this.request('laika_source_state?on_conflict=id', { method: 'POST', data: { id, data }, prefer: 'resolution=merge-duplicates,return=minimal' }); }
  async seen(source, id) { return (await this.request(`laika_seen?source=eq.${encodeURIComponent(source)}&item_id=eq.${encodeURIComponent(id)}&select=item_id&limit=1`)).length > 0; }
  async markSeen(source, id, disposition) { await this.request('laika_seen?on_conflict=source,item_id', { method: 'POST', data: { source, item_id: id, disposition }, prefer: 'resolution=ignore-duplicates,return=minimal' }); }
  async seenMany(source, ids) {
    const seen = new Set();
    for (let i = 0; i < ids.length; i += 50) {
      const filter = ids.slice(i, i + 50).map(id => `"${id.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',');
      for (const row of await this.request(`laika_seen?source=eq.${encodeURIComponent(source)}&item_id=in.${encodeURIComponent(`(${filter})`)}&select=item_id&limit=100`)) seen.add(row.item_id);
    }
    return seen;
  }
  async markSeenMany(source, items) {
    for (let i = 0; i < items.length; i += 100) await this.request('laika_seen?on_conflict=source,item_id', { method: 'POST', data: items.slice(i, i + 100).map(item => ({ source, item_id: item.id, disposition: item.disposition })), prefer: 'resolution=ignore-duplicates,return=minimal' });
  }
  async health(source, status, detail = '') { await this.request('laika_health?on_conflict=source', { method: 'POST', data: { source, status, detail, checked_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' }); }
  async claimDelivery(owner, now = Date.now()) { return (await this.rpc('laika_claim_delivery', { p_owner: owner, p_now: now }))[0]; }
  async delivered(id, owner, now = Date.now()) { await this.rpc('laika_finish_delivery', { p_id: id, p_owner: owner, p_delivered_at: now, p_next: now, p_error: null }); }
  async deliveryFailed(id, owner, next, error) { await this.rpc('laika_finish_delivery', { p_id: id, p_owner: owner, p_delivered_at: null, p_next: next, p_error: error }); }
  async heartbeat(time = Date.now()) { await this.request('laika_runtime?on_conflict=id', { method: 'POST', data: { id: 'heartbeat', data: { time } }, prefer: 'resolution=merge-duplicates,return=minimal' }); }
  async acquireWorker(owner, ttl = 300000) { return this.rpc('laika_acquire_worker', { p_owner: owner, p_ttl_ms: ttl }); }
  async releaseWorker(owner) { await this.rpc('laika_release_worker', { p_owner: owner }); }
  async saveMockCase(payload, eventId) { return this.rpc('laika_save_mock_case', { p_payload: payload, p_event_id: eventId }); }
  async deliveryStatus() { return this.rpc('laika_status', {}); }
  close() {}
}
