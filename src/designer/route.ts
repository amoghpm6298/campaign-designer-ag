// Where you are, in the address (Nimit, 2026-12-03: "why is the URL not changing when I go to any page?"). Every page,
// open item and tab is a query parameter, so a refresh or a shared link lands on the same place, and Back / Forward
// move between pages inside the app. Moving to a page or opening an item adds a history entry (push); switching a tab
// inside a page replaces it, so Back doesn't step through every tab click.
//   ?page=benefits&item=<id>&panel=setup · ?page=products&type=savings · ?c=<session id>&panel=canvas (journeys/campaigns)
import { useEffect } from 'react';

export const urlParam = (k: string): string | null => new URLSearchParams(location.search).get(k);

export function setUrl(patch: Record<string, string | null | undefined>, mode: 'push' | 'replace' = 'replace'): void {
  const url = new URL(location.href);
  for (const [k, v] of Object.entries(patch)) {
    if (v == null || v === '') url.searchParams.delete(k);
    else url.searchParams.set(k, v);
  }
  if (url.href === location.href) return;
  if (mode === 'push') history.pushState(null, '', url);
  else history.replaceState(null, '', url);
}

/** Runs `read` when Back or Forward changes the address, so the page can follow it. */
export function useUrlChange(read: () => void): void {
  useEffect(() => {
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, [read]);
}
