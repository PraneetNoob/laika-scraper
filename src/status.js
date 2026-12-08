import { Store } from './store.js';
import { SupabaseStore } from './supabase-store.js';
const store = process.env.LAIKA_STATE_DRIVER === 'supabase' ? new SupabaseStore() : new Store();
try { console.log(JSON.stringify(await store.deliveryStatus(), null, 2)); } finally { store.close(); }
