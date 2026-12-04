// Everything in the background once the app opens (Nimit, 2026-12-03: "why can't we start prefetching everything once
// I open the homepage?"). Fills the same cache the pages read (swr.ts: memory + localStorage, an hour), so every page,
// dashboard and item opens at once. Runs after the first page has drawn, one request at a time with a short gap, each
// abandoned after 15 seconds, and skips anything already kept. Only reads; nothing leaves the browser but the same
// GET requests the pages would make.
import { getFresh, has } from './swr';

const TABS = ['benefits', 'offers', 'flows', 'campaigns', 'offerings', 'links', 'knowledge', 'catalogue', 'events'];
const TIMEOUT_MS = 15_000;
const GAP_MS = 120;

let running: string | null = null;

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get<T>(path: string, force = false, persist = true): Promise<T | null> {
  if (!force && has(path)) return null;
  try {
    const v = await getFresh<T>(path, TIMEOUT_MS, persist);
    await pause(GAP_MS);
    return v;
  } catch {
    return null;
  }
}

export function prefetchAll(tenantId: string): void {
  if (running === tenantId) return;
  running = tenantId;
  const t = encodeURIComponent(tenantId);
  const go = async () => {
    // 1. The lists every page opens on (cheap).
    for (const p of ['campaigns', 'incentives', 'incentives/usage', 'products', 'links', 'events', 'approvals', 'logos']) {
      if (running !== tenantId) return;
      await get(`/api/${p}?tenantId=${t}`);
    }
    // 2. Each page's dashboards, and each dashboard's saved version (not a re-run).
    for (const tab of TABS) {
      if (running !== tenantId) return;
      const list = await get<{ dashboards?: { id: string }[] }>(`/api/dashboards?tenantId=${t}&tab=${tab}`, true);
      for (const d of list?.dashboards ?? []) await get(`/api/dashboard?tenantId=${t}&tab=${tab}&id=${encodeURIComponent(d.id)}`);
    }
    // 3. The Overview of every live offer and benefit.
    const offers = await get<{ incentives?: { id: string; status?: string }[] }>(`/api/incentives?tenantId=${t}`, true);
    for (const o of offers?.incentives ?? []) {
      if (running !== tenantId) return;
      if (o.status !== 'draft') await get(`/api/incentives/overview?id=${encodeURIComponent(o.id)}&tenantId=${t}`);
      // Its Budget step too (cheap), so Setup draws whole at once.
      await get(`/api/budgets/item?tenantId=${t}&id=${encodeURIComponent(o.id)}`);
    }
    // 4. Every journey and campaign's page, and the Overview of those that have run.
    const items = await get<{ campaigns?: { sessionId: string; state?: string }[] }>(`/api/campaigns?tenantId=${t}`, true);
    for (const c of items?.campaigns ?? []) {
      if (running !== tenantId) return;
      const s = encodeURIComponent(c.sessionId);
      // Item pages are big (50-180 KB each): memory only, so they never crowd the lists out of browser storage.
      await get(`/api/campaign?sessionId=${s}`, false, false);
      if (c.state && c.state !== 'draft') await get(`/api/campaign/overview?sessionId=${s}&tenantId=${t}`);
    }
  };
  // After the first page has drawn.
  const idle = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
  if (idle) idle(() => void go(), { timeout: 3000 });
  else setTimeout(() => void go(), 1500);
}
