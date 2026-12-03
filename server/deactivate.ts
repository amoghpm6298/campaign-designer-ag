// Deactivating a product on Accounts & cards (Nimit, 2026-12-03: "only show Deactivate; on tap, a popup to confirm,
// saying any active benefit or campaign on this product will expire"). One action, previewed first:
//   - what covers ONLY this product and is running (a live or scheduled journey or campaign, a live offer or benefit)
//     stops: the journey or campaign is stopped, the offer or benefit is paused;
//   - what covers it AND other products keeps running for those others (nothing new reaches this product's holders,
//     since a retired product is out of every new scope);
//   - drafts are left alone.
// Then the product is retired (status 'retired'), which can be undone from its history; what was stopped is not
// restarted by putting the product back.
import { listCampaigns, loadStores, withdrawCampaign } from './campaignFiles';
import { incentivesFor, setIncentiveStatus } from './incentives';
import { logosFor } from './logos';
import { makeChange } from './analyst/changes';
import { resolveTenant } from './tenants';

export interface Affected {
  kind: 'journey' | 'campaign' | 'benefit' | 'offer';
  id: string;
  name: string;
}
export interface Impact {
  product: string;
  /** Running and covering only this product: stopped or paused on deactivation. */
  stops: Affected[];
  /** Running and covering other products too: keep running for those. */
  keeps: Affected[];
}

const logosOf = (scope: unknown): string[] | null => (scope && typeof scope === 'object' && 'logos' in scope && Array.isArray((scope as { logos: unknown }).logos) ? ((scope as { logos: string[] }).logos) : null);

export function deactivationImpact(tenantId: string, id: string): Impact | { error: string } {
  const tenant = resolveTenant(tenantId);
  if (!tenant) return { error: 'Unknown bank.' };
  const product = logosFor(tenant).find((l) => l.logo_id === id);
  if (!product) return { error: 'No such product.' };
  const stops: Affected[] = [];
  const keeps: Affected[] = [];
  for (const c of listCampaigns(tenantId)) {
    if (c.state !== 'active' && c.state !== 'scheduled') continue;
    const logos = logosOf(loadStores(c.sessionId).campaign?.scope);
    if (!logos?.includes(id)) continue;
    const a: Affected = { kind: c.kind === 'flow' ? 'journey' : 'campaign', id: c.sessionId, name: c.name };
    (logos.length === 1 ? stops : keeps).push(a);
  }
  for (const i of incentivesFor(tenant)) {
    if (i.status !== 'live') continue;
    const logos = logosOf(i.scope);
    if (!logos?.includes(id)) continue;
    const a: Affected = { kind: i.kind === 'cvp' ? 'benefit' : 'offer', id: i.id, name: i.label };
    (logos.length === 1 ? stops : keeps).push(a);
  }
  return { product: product.name, stops, keeps };
}

export function deactivateProduct(tenantId: string, id: string, by: string): { ok: boolean; error?: string; stopped?: Affected[]; kept?: Affected[] } {
  const impact = deactivationImpact(tenantId, id);
  if ('error' in impact) return { ok: false, error: impact.error };
  const tenant = resolveTenant(tenantId)!;
  const stopped: Affected[] = [];
  for (const a of impact.stops) {
    try {
      if (a.kind === 'journey' || a.kind === 'campaign') withdrawCampaign(a.id, tenantId, by);
      else if (!setIncentiveStatus(tenant, a.id, 'paused', by).ok) continue;
      stopped.push(a);
    } catch {
      /* already stopped by someone else: nothing to do */
    }
  }
  const r = makeChange(tenantId, 'catalogue', 'retire', id, {}, by);
  if (!r.ok) return { ok: false, error: (r as { error?: string }).error ?? 'Not deactivated.', stopped };
  return { ok: true, stopped, kept: impact.keeps };
}
