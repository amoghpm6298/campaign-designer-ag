// The standalone application shell: its own header, navigation and global
// tenant selector. Nothing here comes from the ib-face-mock chrome.
import { CohortsView } from '../designer/CohortsView';
import { BudgetsView } from '../designer/BudgetsView';
import { setUrl, urlParam, useUrlChange } from '../designer/route';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Check, ChevronRight, CreditCard, Gift, Library, Link2, Megaphone, MoreHorizontal, Package, PanelLeftClose, PanelLeftOpen, Route, ShieldCheck, SlidersHorizontal, Trophy, UsersRound, Wallet, X } from 'lucide-react';
import logo from '../assets/hyperfaceMark.jpeg';
import {
  applyOverrides,
  changeCount,
  loadOverrides,
  resetAll,
  type KnowledgeOverrides,
} from '../designer/knowledgeStore';
import { newCampaignId } from '../designer/v2/DesignerV2';
import { setPendingIntent, type IntentChoice } from '../designer/v2/intent';
import { CampaignView, CampaignsHome } from '../designer/v2/CampaignsHome';
import { OffersView } from '../designer/OffersView';
import { LinksView } from '../designer/LinksView';
import { ProductsView } from '../designer/ProductsView';
import { LogosView } from '../designer/LogosView';
import { EventsView } from '../designer/EventsView';
import { AgentSidebar } from '../designer/analyst/AgentSidebar';
import { TAB_OF } from '../designer/analyst/api';
import { fetchLogos } from '../designer/v2/api';
import { CommApprovalsView } from '../designer/CommApprovalsView';
import { KnowledgeBaseView } from '../designer/KnowledgeBaseView';
import { CommSettingsView } from '../designer/CommSettingsView';
import { ReloadPrompt } from './ReloadPrompt';
import { listTenants, seedKnowledge } from '../designer/api';
import { apiUrl } from '../designer/api';
import { prefetchAll } from '../designer/prefetch';
import { loadTenantId, saveTenantId } from '../designer/storage';
import { peek, remember } from '../designer/swr';

const KEPT_TENANTS = 'POST /api/tenants';
const KEPT_SEED = 'POST /api/knowledge/seed';
import type { Capabilities, KnowledgeBase, Tenant } from '../designer/types';

/** The bank, and whether the designer can read its data: "Yes Bank (Data access: Allowed)". */
const tenantLabel = (t: Tenant) => `${t.displayName} (Data access: ${t.warehouseAccess ? 'Allowed' : 'Not allowed'})`;

// 'flows' (always on) is the first page; 'designer' is Campaigns (one-time). Both list items and open one on the canvas.
const OPS: [Page, string, typeof Megaphone][] = [
  ['logos', 'Accounts & cards', CreditCard],
  ['comms', 'Communication settings', SlidersHorizontal],
  ['cohorts', 'Certified Cohorts', UsersRound],
  ['budgets', 'Budget Tracking', Wallet],
  ['events', 'Trigger Events', Activity],
  ['links', 'Verified Links', Link2],
  ['knowledge', 'Knowledge Base', Library],
  ['approvals', 'Comm approvals', ShieldCheck],
];
type Page = 'benefits' | 'flows' | 'designer' | 'knowledge' | 'links' | 'offers' | 'products' | 'logos' | 'events' | 'approvals' | 'comms' | 'cohorts' | 'budgets';
const PAGES: Page[] = ['benefits', 'flows', 'designer', 'knowledge', 'links', 'offers', 'products', 'logos', 'events', 'approvals', 'comms', 'cohorts', 'budgets'];
const isList = (p: Page) => p === 'flows' || p === 'designer';

export function DesignerShell() {
  // Every page is in the address (?page=…, src/designer/route.ts); older links with ?tab=campaigns still open Campaigns.
  const pageFromUrl = (): Page => {
    const p = urlParam('page') === 'campaigns' ? 'designer' : urlParam('page');
    if (p && (PAGES as string[]).includes(p)) return p as Page;
    return urlParam('tab') === 'campaigns' ? 'designer' : 'flows';
  };
  const [page, setPage] = useState<Page>(pageFromUrl);
  // "Nudge these customers" on a benefit's Overview: a new journey with that brief as its first message.
  useEffect(() => {
    const go = (e: Event) => {
      const d = (e as CustomEvent<{ brief?: string; intent?: string }>).detail ?? {};
      const id = newCampaignId();
      setPendingIntent(id, { intent: (d.intent ?? 'usage') as IntentChoice['intent'], kind: 'flow', brief: d.brief });
      setPage('flows');
      setOpenId(id);
    };
    window.addEventListener('cv:new-journey', go);
    return () => window.removeEventListener('cv:new-journey', go);
  }, []);
  // "Waiting for approvals" on a campaign opens Comm approvals at that campaign.
  const [approvalsFocus, setApprovalsFocus] = useState<string | null>(null);
  useEffect(() => {
    const go = (e: Event) => {
      setApprovalsFocus((e as CustomEvent<{ sessionId?: string }>).detail?.sessionId ?? null);
      setOpenId(null);
      setPage('approvals');
    };
    window.addEventListener('cv:open-approvals', go);
    return () => window.removeEventListener('cv:open-approvals', go);
  }, []);
  // The open campaign, if any; kept in the address (?c=…) so a link or a refresh opens it again.
  const [openId, setOpenId] = useState<string | null>(() => new URLSearchParams(location.search).get('c'));
  // Opened from a signed view link: one campaign, read-only, no navigation.
  const viewOnly = useMemo(() => new URLSearchParams(location.search).has('view'), []);
  // Write the page and the open journey or campaign into the address. A move to another page or item is a history
  // entry (Back returns to it); the page's own parameters (an open offer, a tab) are cleared when the page changes.
  const lastPlace = useRef<{ page: Page; openId: string | null } | null>(null);
  useEffect(() => {
    const before = lastPlace.current;
    lastPlace.current = { page, openId };
    const moved = !!before && (before.page !== page || before.openId !== openId);
    setUrl(
      {
        page: page === 'flows' ? null : page === 'designer' ? 'campaigns' : page,
        tab: null,
        c: openId,
        ...(moved ? { item: null, type: null, ...(before!.openId !== openId || before!.page !== page ? { panel: null } : {}) } : {}),
      },
      moved ? 'push' : 'replace',
    );
  }, [openId, page]);
  // Back / Forward: follow the address.
  const followUrl = useCallback(() => {
    lastPlace.current = null;
    setPage(pageFromUrl());
    setOpenId(urlParam('c'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useUrlChange(followUrl);
  // A reload opens at once on the banks and knowledge kept from last time (swr.ts); the fresh ones replace them.
  const [tenants, setTenants] = useState<Tenant[]>(() => peek<{ tenants: Tenant[] }>(KEPT_TENANTS)?.tenants ?? []);
  // A link from the MCP names its bank (?bank=), so it opens on the right one whatever this browser last used.
  const [tenantId, setTenantId] = useState<string>(() => new URLSearchParams(location.search).get('bank') ?? loadTenantId() ?? '');
  // THE SEED IS RECOMPUTED EVERY LOAD, and the user's changes are applied on
  // top. It used to be read wholesale from localStorage and returned early if
  // present, which froze all 35 entries the first time anyone edited one —
  // every later seed improvement became invisible to that user and to their
  // agent, with nothing on screen to say so.
  const [seed, setSeed] = useState<KnowledgeBase | null>(() => peek<{ knowledge: KnowledgeBase }>(KEPT_SEED)?.knowledge ?? null);
  const [overrides, setOverrides] = useState<KnowledgeOverrides>(() => loadOverrides());
  const knowledge = useMemo(() => (seed ? applyOverrides(seed, overrides) : null), [seed, overrides]);
  const [capabilities, setCapabilities] = useState<Capabilities | null>(() => peek<{ capabilities: Capabilities | null }>(KEPT_SEED)?.capabilities ?? null);
  const [bootError, setBootError] = useState<string | null>(null);
  // Persisted, because a collapsed rail that springs back open on every
  // reload is a preference the product keeps overruling.
  const [railOpen, setRailOpen] = useState(() => localStorage.getItem('hf-rail') !== 'collapsed');
  // Ops is folded away by default; the choice is remembered. It opens by itself while one of its pages is showing.
  const [opsOpen, setOpsOpen] = useState(() => {
    try {
      return localStorage.getItem('hf-ops') === 'open';
    } catch {
      return false;
    }
  });
  const showOps = opsOpen || OPS.some(([k]) => k === page);
  const toggleOps = () => {
    const next = !showOps;
    setOpsOpen(next);
    try {
      localStorage.setItem('hf-ops', next ? 'open' : 'closed');
    } catch {
      /* per-browser nicety only */
    }
  };
  useEffect(() => {
    localStorage.setItem('hf-rail', railOpen ? 'open' : 'collapsed');
  }, [railOpen]);

  useEffect(() => {
    let cancelled = false;
    listTenants()
      .then(({ tenants: list }) => {
        if (cancelled) return;
        remember(KEPT_TENANTS, { tenants: list });
        setTenants(list);
        setTenantId((current) => (current && list.some((t) => t.tenantId === current) ? current : list[0]?.tenantId ?? ''));
      })
      .catch((e) => !cancelled && setBootError((e as Error).message));
    seedKnowledge()
      .then(({ knowledge: seeded, capabilities: caps }) => {
        if (cancelled) return;
        remember(KEPT_SEED, { knowledge: seeded, capabilities: caps });
        setCapabilities(caps);
        setSeed(seeded);
      })
      .catch((e) => !cancelled && setBootError((e as Error).message));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (tenantId) saveTenantId(tenantId);
  }, [tenantId]);

  const tenant = tenants.find((t) => t.tenantId === tenantId) ?? null;
  // Each page's lists load in the background once the bank is known, so the first visit to a tab is instant too.
  useEffect(() => {
    // Everything else in the background once the first page has drawn (src/designer/prefetch.ts).
    if (tenant) prefetchAll(tenant.tenantId);
  }, [tenant?.tenantId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Pending Comm approvals, counted on the sidebar item. Refreshed on page changes and whenever a decision or a build changes the queue.
  const [pendingApprovals, setPendingApprovals] = useState(0);
  useEffect(() => {
    if (!tenant) return;
    let live = true;
    const load = () =>
      fetch(apiUrl(`/api/approvals?tenantId=${encodeURIComponent(tenant.tenantId)}`))
        .then((r) => r.json())
        .then((d: { campaigns?: { records: { status: string }[] }[] }) => live && setPendingApprovals((d.campaigns ?? []).reduce((n, c) => n + c.records.filter((r) => r.status === 'pending').length, 0)))
        .catch(() => undefined);
    load();
    window.addEventListener('cv:approvals-changed', load);
    return () => {
      live = false;
      window.removeEventListener('cv:approvals-changed', load);
    };
  }, [tenant, page, openId]);
  // The bank's card logos, counted on the Card logos item.
  const [logoCount, setLogoCount] = useState(0);
  useEffect(() => {
    if (!tenant) return;
    let live = true;
    fetchLogos(tenant.tenantId).then((l) => live && setLogoCount(l.length)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [tenant]);
  // The benefit or offer open on its page, so the page agent answers about that one item.
  const [agentFocus, setAgentFocus] = useState<{ id: string; label: string } | null>(null);
  // "Use it in a journey / campaign" from a benefit or offer: that page's agent opens full page with the ask written.
  const [compose, setCompose] = useState<{ page: Page; text: string } | null>(null);
  // Live benefits, live offers and live cross-sell products, counted on their items (Nimit, 2026-12-04).
  const [liveBenefits, setLiveBenefits] = useState(0);
  const [liveOffers, setLiveOffers] = useState(0);
  const [liveProducts, setLiveProducts] = useState(0);
  useEffect(() => {
    if (!tenant) return;
    let live = true;
    const q = `tenantId=${encodeURIComponent(tenant.tenantId)}`;
    fetch(apiUrl(`/api/incentives?${q}`))
      .then((r) => r.json())
      .then((d: { incentives?: { kind?: string; status?: string }[] }) => {
        if (!live) return;
        const on = (d.incentives ?? []).filter((i) => i.status === 'live');
        setLiveBenefits(on.filter((i) => i.kind === 'cvp').length);
        setLiveOffers(on.filter((i) => i.kind !== 'cvp').length);
      })
      .catch(() => undefined);
    fetch(apiUrl(`/api/products?${q}`))
      .then((r) => r.json())
      .then((d: { products?: { status?: string }[] }) => live && setLiveProducts((d.products ?? []).filter((p) => p.status === 'live').length))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [tenant, page, openId]);
  // Running now, counted on each item: live flows on Flows, active campaigns on Campaigns.
  const [activeCampaigns, setActiveCampaigns] = useState(0);
  const [liveFlows, setLiveFlows] = useState(0);
  useEffect(() => {
    if (!tenant) return;
    let live = true;
    fetch(apiUrl(`/api/campaigns?tenantId=${encodeURIComponent(tenant.tenantId)}`))
      .then((r) => r.json())
      .then((d: { campaigns?: { sessionId?: string; state?: string; kind?: string }[] }) => {
        if (!live) return;
        const all = d.campaigns ?? [];
        setActiveCampaigns(all.filter((c) => c.kind !== 'flow' && c.state === 'active').length);
        setLiveFlows(all.filter((c) => c.kind === 'flow' && c.state === 'active').length);
        // An item opened from a link: highlight the list it belongs to.
        const open = openId && all.find((c) => c.sessionId === openId);
        if (open) setPage((p) => (isList(p) ? (open.kind === 'flow' ? 'flows' : 'designer') : p));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [tenant, page, openId]);

  // The Knowledge Base's changes live on the server, per bank, shared by the team (server/knowledgeOverrides.ts).
  // On choosing a bank they are loaded; a browser's own older changes are sent up once if the bank has none yet.
  // Every change here is saved back (debounced); the agent's changes arrive with "agent:made".
  const kbSynced = useRef<string>('');
  const kbReady = useRef(false);
  useEffect(() => {
    if (!tenantId) return;
    let live = true;
    kbReady.current = false;
    const pull = () =>
      fetch(apiUrl(`/api/knowledge/overrides?tenantId=${encodeURIComponent(tenantId)}`))
        .then((r) => r.json())
        .then(async (d: { overrides?: KnowledgeOverrides; exists?: boolean }) => {
          if (!live) return;
          const local = loadOverrides();
          const movedKey = `hf.kb.moved.${tenantId}`;
          let moved = false;
          try {
            moved = localStorage.getItem(movedKey) === '1';
          } catch {
            /* private window */
          }
          if (!d.exists && !moved && changeCount(local) + local.documents.length > 0) {
            await fetch(apiUrl(`/api/knowledge/overrides?tenantId=${encodeURIComponent(tenantId)}`), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(local) });
            try {
              localStorage.setItem(movedKey, '1');
            } catch {
              /* private window */
            }
            kbSynced.current = JSON.stringify(local);
            setOverrides(local);
          } else {
            const o = d.overrides ?? local;
            kbSynced.current = JSON.stringify(o);
            setOverrides(o);
          }
          kbReady.current = true;
        })
        .catch(() => {
          kbReady.current = true;
        });
    void pull();
    const onMade = (e: Event) => (e as CustomEvent<{ tab: string }>).detail?.tab === 'knowledge' && void pull();
    window.addEventListener('agent:made', onMade);
    return () => {
      live = false;
      window.removeEventListener('agent:made', onMade);
    };
  }, [tenantId]);
  useEffect(() => {
    if (!tenantId || !kbReady.current) return;
    const body = JSON.stringify(overrides);
    if (body === kbSynced.current) return;
    const t = setTimeout(() => {
      kbSynced.current = body;
      void fetch(apiUrl(`/api/knowledge/overrides?tenantId=${encodeURIComponent(tenantId)}`), { method: 'PUT', headers: { 'content-type': 'application/json' }, body });
    }, 600);
    return () => clearTimeout(t);
  }, [overrides, tenantId]);

  // Drops the user's CHANGES, not the knowledge. The seed is recomputed on
  // every load, so this can no longer lose anything that was ours to give.
  const resetKnowledge = useCallback(() => setOverrides(resetAll()), []);

  return (
    <>
      <ReloadPrompt />
      {/* THE RAIL \u2014 agent360's `Sidebar`, ported.
          White, 60px collapsed, 256px expanded, with the preference kept.
          It used to be navy, argued for as "the one dark surface, product
          chrome rather than a theme". That argument held while this app was
          judged on its own; it does not hold next to the company console,
          whose rail is white. Matching the house style and keeping our own
          chrome were never both available. */}
      {/* A signed view link shows one campaign and nothing to navigate to. */}
      {!viewOnly && (
      <aside
        className={`shrink-0 bg-white border-r border-border flex flex-col h-screen max-h-[100dvh] sticky top-0 self-start transition-[width] duration-200 ease-out ${
          railOpen ? 'w-64' : 'w-[60px]'
        }`}
      >
        {/* h-16, the height every pane header in this product now uses, so the
            rail's foot and the headers beside it sit on one line. */}
        <div className={`h-16 flex items-center shrink-0 ${railOpen ? 'px-4 gap-2.5' : 'justify-center'}`}>
          {railOpen && (
            <>
              {/* The full Hyperface app mark (navy square, teal swoosh) at
                  36px with rounded corners: big enough that the swoosh reads. */}
              <span className="flex flex-1 items-center gap-2.5 min-w-0">
                <span className="w-9 h-9 rounded-[9px] overflow-hidden shrink-0">
                  <img src={logo} alt="" aria-hidden="true" width={36} height={36} className="w-full h-full object-cover" />
                </span>
                <span className="leading-tight min-w-0">
                  {/* 12.5px semibold, not 14px bold: at 14px a longer product
                      name truncates inside a 256px drawer. */}
                  <span className="block text-text-primary font-semibold text-[12.5px] truncate">Smart Engage v2</span>
                  <span className="block text-text-tertiary text-[11px]">Hyperface</span>
                </span>
              </span>
            </>
          )}
          <button
            onClick={() => setRailOpen((v) => !v)}
            title={railOpen ? 'Collapse sidebar' : 'Expand sidebar'}
            aria-label={railOpen ? 'Collapse sidebar' : 'Expand sidebar'}
            aria-expanded={railOpen}
            className="grid place-items-center w-8 h-8 rounded-lg text-text-tertiary hover:bg-surface-subtle hover:text-text-secondary shrink-0"
          >
            {railOpen ? <PanelLeftClose className="w-[18px] h-[18px]" /> : <PanelLeftOpen className="w-[18px] h-[18px]" />}
          </button>
        </div>

        <nav
          aria-label="Sections"
          className={`mt-2 flex-1 min-h-0 overflow-y-auto hf-scroll flex flex-col gap-1 ${
            railOpen ? 'px-3' : 'px-0 items-center'
          }`}
        >
          {(() => {
          // The core of the product first: what the bank offers (CVPs and offers), the always-on journeys around
          // them (flows), and one-time tries (campaigns). Analysis lives on each of those pages, in its agent. The rest is Ops, folded away.
          const item = ([k, label, Icon]: [Page, string, typeof Megaphone]) => {
            const on = page === k;
            return (
              <button
                key={k}
                onClick={() => {
                  setPage(k);
                  if (isList(k)) setOpenId(null);
                }}
                title={label}
                aria-label={label}
                aria-current={on ? 'page' : undefined}
                className={`relative flex items-center rounded-lg transition-colors ${
                  railOpen ? 'gap-2.5 px-3 h-9 text-sm w-full' : 'justify-center w-9 h-9'
                } ${
                  on
                      ? 'bg-[#f2f4f7] text-[#101828] font-medium'
                      : 'text-[#667085] hover:bg-surface-subtle hover:text-text-secondary'
                }`}
              >
                {/* A 3px bar at the edge, not a filled row: at rail width a
                    solid fill on white reads as a button, not a selection. */}
                {on && <span className={`absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r bg-[#101828]`} />}
                <Icon className="w-[18px] h-[18px] shrink-0" />
                {railOpen && <span className="truncate">{label}</span>}
                {(
                  [
                    ['benefits', liveBenefits, 'benefit'],
                    ['offers', liveOffers, 'offer'],
                    ['products', liveProducts, 'product'],
                  ] as const
                ).map(([key, n, word]) =>
                  k === key && n > 0 ? (
                    <span
                      key={key}
                      className={railOpen ? 'ml-auto inline-flex items-center h-5 px-1.5 rounded-full bg-[#f2f4f7] text-[11px] font-medium tabular-nums text-[#475467]' : 'absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-primary'}
                      aria-label={`${n} live`}
                      title={`${n} ${word}${n === 1 ? '' : 's'} live now`}
                    >
                      {railOpen ? n : ''}
                    </span>
                  ) : null,
                )}
                {k === 'flows' && liveFlows > 0 && (
                  <span
                    className={railOpen ? 'ml-auto inline-flex items-center h-5 px-1.5 rounded-full bg-[#f2f4f7] text-[11px] font-medium tabular-nums text-[#475467]' : 'absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-primary'}
                    aria-label={`${liveFlows} live`}
                    title={`${liveFlows} flow${liveFlows === 1 ? '' : 's'} live now`}
                  >
                    {railOpen ? liveFlows : ''}
                  </span>
                )}
                {k === 'designer' && activeCampaigns > 0 && (
                  <span
                    className={railOpen ? 'ml-auto inline-flex items-center h-5 px-1.5 rounded-full bg-[#f2f4f7] text-[11px] font-medium tabular-nums text-[#475467]' : 'absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-primary'}
                    aria-label={`${activeCampaigns} active`}
                    title={`${activeCampaigns} campaign${activeCampaigns === 1 ? '' : 's'} running now`}
                  >
                    {railOpen ? activeCampaigns : ''}
                  </span>
                )}
                {k === 'logos' && logoCount > 0 && (
                  <span
                    className={railOpen ? 'ml-auto inline-flex items-center h-5 px-1.5 rounded-full bg-[#f2f4f7] text-[11px] font-medium tabular-nums text-[#475467]' : 'absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-primary'}
                    aria-label={`${logoCount} products`}
                    title={`${logoCount} product${logoCount === 1 ? '' : 's'}`}
                  >
                    {railOpen ? logoCount : ''}
                  </span>
                )}
                {/* Waiting for someone to act: soft orange, unlike the plain grey counts (Nimit, 2026-12-04). */}
                {k === 'approvals' && pendingApprovals > 0 && (
                  <span
                    className={railOpen ? 'ml-auto inline-flex items-center h-5 px-1.5 rounded-full bg-[#fff4e5] text-[11px] font-semibold tabular-nums text-[#c2410c]' : 'absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-[#f79009]'}
                    aria-label={`${pendingApprovals} pending`}
                    title={`${pendingApprovals} message${pendingApprovals === 1 ? '' : 's'} waiting for approval`}
                  >
                    {railOpen ? pendingApprovals : ''}
                  </span>
                )}
              </button>
            );
          };
          return (
            <>
              {/* Two teams, two tabs: the card team's standing benefits, and marketing's offers. A bank may use either or both. */}
              {/* Named like Engage below (Nimit, 2026-12-03): what the bank creates, then how it engages customers. */}
              <div role="group" aria-label="Create" className="flex flex-col gap-1">
                {railOpen && <span className="hf-group-h">Create</span>}
                {tenant?.modules?.benefits !== false && item(['benefits', 'Benefits / CVP', Trophy])}
                {tenant?.modules?.offers !== false && item(['offers', 'Offers', Gift])}
                {/* The cross-sell catalogue (was Offerings) is something the bank creates too (Nimit, 2026-12-03). */}
                {item(['products', 'Cross-sell catalogue', Package])}
              </div>
              <span className="hf-rule" aria-hidden="true" />
              {/* What runs around the offers: always-on flows and one-time campaigns. */}
              <div role="group" aria-label="Engage" className="flex flex-col gap-1">
                {railOpen && <span className="hf-group-h">Engage</span>}
                {(
                  [
                    ['flows', 'Journeys', Route],
                    ['designer', 'Campaigns', Megaphone],
                  ] as [Page, string, typeof Megaphone][]
                ).map(item)}
              </div>
              <span className="hf-rule" aria-hidden="true" />
              <button
                type="button"
                className={`hf-ops-toggle ${railOpen ? '' : 'rail'}`}
                aria-expanded={showOps}
                aria-controls="hf-ops"
                title={showOps ? 'Hide Operations' : 'Show Operations'}
                onClick={() => toggleOps()}
              >
                {railOpen ? <span>Operations</span> : <MoreHorizontal className="w-[18px] h-[18px]" />}
                {railOpen && <ChevronRight className={`hf-ops-chev ${showOps ? 'open' : ''}`} />}
                {/* Approvals waiting must not vanish when Ops is closed. */}
                {!showOps && pendingApprovals > 0 && (
                  <span className={railOpen ? 'hf-ops-badge' : 'hf-ops-dot'} title={`${pendingApprovals} message${pendingApprovals === 1 ? '' : 's'} waiting for approval`}>
                    {railOpen ? pendingApprovals : ''}
                  </span>
                )}
              </button>
              {showOps && (
                <div id="hf-ops" className="flex flex-col gap-1" role="group" aria-label="Operations">
                  {OPS.map(item)}
                </div>
              )}
            </>
          );
          })()}
        </nav>

        {/* The tenant belongs down here, not in a top bar. It is set once and
            then read, so it is reference rather than navigation \u2014 the slot
            agent360 gives to identity. */}
        <div className={`sticky bottom-0 z-10 bg-white border-t border-border shrink-0 ${railOpen ? 'px-3 py-3' : 'py-3'}`}>
          {railOpen ? (
            <div className="px-1">
              <label
                className="block mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-text-tertiary"
                htmlFor="hf-tenant"
              >
                Tenant
              </label>
              <select
                id="hf-tenant"
                value={tenantId}
                onChange={(e) => {
                  setTenantId(e.target.value);
                  setOpenId(null); // a campaign belongs to one bank
                  setUrl({ item: null, panel: null }); // so does an open offer or benefit
                }}
                className="w-full h-9 px-2.5 text-[13px] rounded-[var(--radius-input)] border border-border bg-white text-text-primary focus:outline-none focus:border-[#8FB9F8] focus:shadow-[var(--shadow-focus-ring)]"
              >
                {!tenants.length && <option value="">Loading\u2026</option>}
                {tenants.map((t) => (
                  <option key={t.tenantId} value={t.tenantId}>
                    {t.displayName}
                  </option>
                ))}
              </select>
              {tenant && (
                <div
                  className={`mt-2 px-0.5 flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider ${tenant.warehouseAccess ? 'text-[#067647]' : 'text-text-tertiary'}`}
                  title={tenant.warehouseAccess ? "The designer explores and sizes buckets from this bank's data" : "The designer works from your answers and its own knowledge"}
                >
                  {tenant.warehouseAccess ? 'Live data access' : 'No live data access'}
                  {tenant.warehouseAccess ? <Check className="w-3.5 h-3.5" strokeWidth={2.5} aria-hidden="true" /> : <X className="w-3.5 h-3.5" strokeWidth={2.5} aria-hidden="true" />}
                </div>
              )}
            </div>
          ) : (
            <span
              className="mx-auto grid w-8 h-8 place-items-center rounded-full bg-primary-light text-primary text-[11.5px] font-bold"
              title={tenant ? tenantLabel(tenant) : tenantId}
            >
              {(tenant?.displayName ?? tenantId ?? '?').slice(0, 2).toUpperCase()}
            </span>
          )}
        </div>
      </aside>
      )}

      <div className="hf-main">
      <div className="ds-body">
        {bootError && (
          <div className="cd-configerr">
            <b>The local API is not reachable.</b>
            <p style={{ margin: '8px 0 0' }}>{bootError}</p>
            <p style={{ margin: '8px 0 0' }}>
              Start it with <code>npm run dev:designer</code> from the <code>drip-campaigns</code> directory.
            </p>
          </div>
        )}
        {!bootError && isList(page) && knowledge && tenant && openId && (
          <CampaignView key={`${tenant.tenantId}:${openId}`} knowledge={knowledge} tenant={tenant} sessionId={openId} onBack={() => setOpenId(null)} />
        )}
        {!bootError && isList(page) && knowledge && tenant && !openId && !viewOnly && (
          <CampaignsHome key={`${tenant.tenantId}:${page}`} tenant={tenant} kind={page === 'flows' ? 'flow' : 'campaign'} onOpen={setOpenId} onCreate={(choice) => {
              const id = newCampaignId();
              setPendingIntent(id, choice);
              setOpenId(id);
            }} />
        )}
        {!bootError && isList(page) && (!knowledge || !tenant) && (
          <div style={{ padding: 30, fontSize: 13, color: 'var(--gray-600)' }}>Loading tenant and knowledge base…</div>
        )}
        {!bootError && page === 'links' && <LinksView key={tenant?.tenantId} tenant={tenant} />}
        {!bootError && page === 'approvals' && <CommApprovalsView key={`${tenant?.tenantId}:${approvalsFocus}`} tenant={tenant} focusId={approvalsFocus} />}
        {!bootError && page === 'products' && <ProductsView key={tenant?.tenantId} tenant={tenant} />}
        {!bootError && page === 'logos' && <LogosView key={tenant?.tenantId} tenant={tenant} />}
        {!bootError && page === 'events' && <EventsView key={tenant?.tenantId} tenant={tenant} />}
        {!bootError && page === 'cohorts' && <CohortsView key={tenant?.tenantId} tenant={tenant} />}
        {!bootError && page === 'budgets' && <BudgetsView key={tenant?.tenantId} tenant={tenant} />}
        {!bootError && (page === 'offers' || page === 'benefits') && (
          <OffersView
            key={`${tenant?.tenantId}-${page}`}
            kind={page === 'benefits' ? 'cvp' : 'offer'}
            tenant={tenant}
            onFocus={setAgentFocus}
            onCompose={(kind, text) => {
              const to: Page = kind === 'flow' ? 'flows' : 'designer';
              setOpenId(null);
              setPage(to);
              setCompose({ page: to, text });
            }}
            onOpenItem={(id, kind) => {
              setPage(kind === 'flow' ? 'flows' : 'designer');
              setOpenId(id);
            }}
          />
        )}
        {!bootError && page === 'comms' && knowledge && (
          <CommSettingsView knowledge={knowledge} seed={seed} overrides={overrides} onOverrides={setOverrides} tenant={tenant} />
        )}
        {!bootError && page === 'knowledge' && knowledge && (
          <KnowledgeBaseView
            knowledge={knowledge}
            capabilities={capabilities}
            seed={seed}
            overrides={overrides}
            onOverrides={setOverrides}
            onReset={resetKnowledge}
            tenant={tenant}
          />
        )}
      </div>
      </div>
      {/* Each page's agent, on the right: analysis, dashboards and drafts for the items on that page. */}
      {!bootError && tenant?.warehouseAccess && TAB_OF[page] && !(isList(page) && openId) && (
        <AgentSidebar
          key={`${tenant.tenantId}:${TAB_OF[page]}:${(page === 'benefits' || page === 'offers') && agentFocus ? agentFocus.id : ''}`}
          tenantId={tenant.tenantId}
          tab={TAB_OF[page]!}
          focus={(page === 'benefits' || page === 'offers') ? agentFocus : null}
          compose={compose && compose.page === page ? compose.text : null}
          onComposed={() => setCompose(null)}
          onOpenItem={(d) => {
            if (d.kind === 'flow' || d.kind === 'campaign') {
              setPage(d.kind === 'flow' ? 'flows' : 'designer');
              setOpenId(d.id);
            } else {
              setPage(d.kind === 'benefit' ? 'benefits' : 'offers');
              // The page opens the draft once it has loaded its list.
              setTimeout(() => window.dispatchEvent(new CustomEvent('offers:open', { detail: { id: d.id } })), 300);
            }
          }}
        />
      )}
    </>
  );
}
