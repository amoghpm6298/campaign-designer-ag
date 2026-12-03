// Writes the customer-facing display (Claude Haiku) and the banner (the image model) for every offer and benefit
// that has none yet (Nimit, 2026-12-03). Re-runnable: an offer that already has a display title and an image is
// skipped. Usage: npx vite-node scripts/offer-content.ts [TEN-YES TEN-IBL ...]   (default: TEN-YES and TEN-IBL)
// COSTS MONEY: about 5 cents an image. Run only with Nimit's yes to this run and its cost (he stopped a full run on
// 2026-12-03). Pass --words-only to write the display words without images.
process.loadEnvFile(new URL('../.env', import.meta.url).pathname);
const { writeDisplay } = await import('../server/offerAgent/creative');
const { incentivesFor } = await import('../server/incentives');
const { resolveTenant } = await import('../server/tenants');

const wordsOnly = process.argv.includes('--words-only');
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const banks = args.length ? args : ['TEN-YES', 'TEN-IBL'];
for (const tenantId of banks) {
  const tenant = resolveTenant(tenantId);
  if (!tenant) {
    console.log(`${tenantId}: unknown bank`);
    continue;
  }
  for (const i of incentivesFor(tenant)) {
    const d = (i.spec as { display?: { title?: string; illustrationUrl?: string } } | undefined)?.display;
    if (d?.title && d?.illustrationUrl) {
      console.log(`${tenantId} ${i.id}: already done`);
      continue;
    }
    const r = await writeDisplay(tenantId, i.id, { content: !d?.title, image: !wordsOnly && !d?.illustrationUrl });
    console.log(`${tenantId} ${i.id}: ${r.ok ? `written${r.imageError ? ` (image failed: ${r.imageError})` : ''}` : `failed: ${r.error}`}`);
  }
}
