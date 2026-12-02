// One cache under every page's reads (Nimit, 2026-12-02: "too much latency, a lot of loading states").
//
// Installed once, before the app renders, around window.fetch, so the ~30 places that read a list need no change:
//   - The same read asked for twice at once (three parts of a page wanting the product list) goes out once.
//   - A list read in the last 10 minutes is shown at once on the next visit, and fetched again quietly in the
//     background so the visit after that is fresh.
//   - Never stale after a change: any request that isn't a plain read (a save, a delete, an agent's run) marks every
//     cached list as out of date, when it starts and again when its response ends (an agent streams, so "ends" is
//     when the run finishes). The next read then waits for fresh data, exactly as before this cache.
// Only the lists below are cached; everything else (a campaign's own files, versions, analytics, streams) goes
// straight to the server as before.

const CACHEABLE = [
  '/api/tenants',
  '/api/logos',
  '/api/events',
  '/api/campaigns',
  '/api/incentives',
  '/api/incentives/usage',
  '/api/products',
  '/api/links',
  '/api/approvals',
  '/api/bank-settings',
  '/api/knowledge/seed',
  '/api/knowledge/overrides',
  '/api/signals',
  '/api/fields',
  '/api/dashboards',
  '/api/analyst/chats',
  '/api/changes',
];
const MAX_AGE_MS = 10 * 60_000;

interface Entry {
  at: number;
  status: number;
  headers: [string, string][];
  body: string;
}
const cache = new Map<string, Entry>();
const inFlight = new Map<string, Promise<Entry>>();
let changedAt = 0;

const pathOf = (url: string) => {
  try {
    return new URL(url, location.href).pathname.replace(/^.*?(\/api\/)/, '/api/');
  } catch {
    return '';
  }
};
const cacheable = (url: string) => {
  const p = pathOf(url);
  return CACHEABLE.includes(p) && !/[?&]refresh=1/.test(url);
};
const toResponse = (e: Entry) => new Response(e.body, { status: e.status, headers: e.headers });

export function installFetchCache(): void {
  const real = window.fetch.bind(window);
  const read = (url: string, init?: RequestInit): Promise<Entry> => {
    const running = inFlight.get(url);
    if (running) return running;
    const p = real(url, init)
      .then(async (r) => {
        const e: Entry = { at: Date.now(), status: r.status, headers: [...r.headers.entries()], body: await r.text() };
        // Only good answers are kept, and only if nothing changed while this one was on its way.
        if (r.ok && e.at >= changedAt) cache.set(url, e);
        return e;
      })
      .finally(() => inFlight.delete(url));
    inFlight.set(url, p);
    return p;
  };

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (!pathOf(url).startsWith('/api/')) return real(input, init);

    if (method !== 'GET' && method !== 'HEAD') {
      // A change: everything cached is out of date now, and again once its response has ended.
      changedAt = Date.now();
      cache.clear();
      const r = await real(input, init);
      if (!r.body) {
        changedAt = Date.now();
        return r;
      }
      const ended = new TransformStream({
        flush() {
          changedAt = Date.now();
          cache.clear();
        },
      });
      return new Response(r.body.pipeThrough(ended), { status: r.status, statusText: r.statusText, headers: r.headers });
    }

    if (!cacheable(url) || init?.cache === 'no-store') return real(input, init);
    const hit = cache.get(url);
    if (hit && hit.at >= changedAt && Date.now() - hit.at < MAX_AGE_MS) {
      // Shown at once; refreshed quietly for next time.
      if (Date.now() - hit.at > 2000) void read(url, init).catch(() => undefined);
      return toResponse(hit);
    }
    return toResponse(await read(url, init));
  };
}

/** Loads each page's lists in the background right after sign-in, so the first visit to a tab is instant too. */
export function prefetchLists(urlOf: (path: string) => string, tenantId: string): void {
  const t = encodeURIComponent(tenantId);
  const urls = [
    `/api/logos?tenantId=${t}`,
    `/api/events?tenantId=${t}`,
    `/api/campaigns?tenantId=${t}`,
    `/api/incentives?tenantId=${t}`,
    `/api/incentives/usage?tenantId=${t}`,
    `/api/products?tenantId=${t}`,
    `/api/links?tenantId=${t}`,
    `/api/approvals?tenantId=${t}`,
    `/api/bank-settings?tenantId=${t}`,
    `/api/signals?tenantId=${t}`,
    `/api/fields?tenantId=${t}`,
    ...['benefits', 'offers', 'flows', 'campaigns'].map((tab) => `/api/dashboards?tenantId=${t}&tab=${tab}`),
  ];
  const go = () => urls.forEach((u, i) => setTimeout(() => void fetch(urlOf(u)).catch(() => undefined), i * 60));
  const idle = (window as unknown as { requestIdleCallback?: (f: () => void) => void }).requestIdleCallback;
  if (idle) idle(go);
  else setTimeout(go, 500);
}
