// What an offer or benefit's status reads as, by its dates (2026-12-04: a live one before its start date said "Live"
// on its card while the filter counted it as Scheduled). One place, for the cards, the filter and the item page.
export type ShownStatus = 'draft' | 'scheduled' | 'live' | 'paused' | 'ended';
const todayIso = () => new Date().toISOString().slice(0, 10);
export function statusOf(o: { status: 'live' | 'paused' | 'draft'; validFrom?: string; validTo?: string }): ShownStatus {
  if (o.status !== 'live') return o.status;
  if (o.validFrom && o.validFrom > todayIso()) return 'scheduled';
  if (o.validTo && o.validTo < todayIso()) return 'ended';
  return 'live';
}
export const SHOWN_LABEL: Record<ShownStatus, string> = { draft: 'Draft', scheduled: 'Scheduled', live: 'Live', paused: 'Paused', ended: 'Ended' };
