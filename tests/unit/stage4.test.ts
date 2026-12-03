// Bank-wide, stage 4 (Nimit, 2026-12-02): Links and Offerings for savings customers, the page agents' savings and
// debit definitions, the debit card cost estimate, and the MCP's savings and debit goals.
import { beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { listLinks } from '../../server/links';
import { analystPrompt } from '../../server/analyst/prompt';
import { STARTERS } from '../../server/analyst/lenses';
import { estimateChange } from '../../server/analyst/extras';
import { MCP_TOOLS } from '../../server/mcp/tools';
import { warehouseAvailable } from '../../server/warehouse';

const hasCasa = warehouseAvailable('yesbank');

describe('stage 4: the rest of the platform, bank-wide', () => {
  // The starting menu (its example debit benefit), not whatever this machine's Yes Bank menu holds.
  beforeAll(() => {
    process.env.INCENTIVES_DIR = mkdtempSync(join(tmpdir(), 'cd-inc-'));
  });
  it('Links has the savings pages for a bank with savings accounts, each usable in SMS', () => {
    const refs = listLinks('TEN-YES').map((l) => l.ref);
    for (const r of ['add_money', 'set_up_autopay', 'activate_debit_card', 'update_kyc', 'open_fd', 'open_rd', 'turn_on_sweep', 'upgrade_account', 'change_salary_account']) expect(refs, r).toContain(r);
    for (const l of listLinks('TEN-YES').filter((x) => x.ref === 'open_fd' || x.ref === 'change_salary_account')) expect(l.shortUrl).toBeTruthy();
    // card pages are still there
    expect(refs).toEqual(expect.arrayContaining(['activate_card', 'apply_upgrade']));
  });

  it('page agents use the platform\'s own savings and debit definitions', () => {
    const p = analystPrompt('flows', null, 'YES');
    expect(p).toMatch(/# Savings accounts and debit cards/);
    expect(p).toMatch(/Idle money: the smallest of the last three full months' lowest balances[\s\S]*Never the month-end balance/);
    expect(p).toMatch(/Debit card spend: account_txns with channel POS or ECOM/);
    expect(p).not.toMatch(/bank's card team/);
    expect(STARTERS.flows.join(' ')).toMatch(/savings customers/);
  });

  it.skipIf(!hasCasa)('the debit card benefit is costed on debit card purchases, not credit card spend', () => {
    const r = estimateChange('TEN-YES', 'debit_rewards_1pct', {}) as { now?: { perMonth: number; cards: unknown }; error?: string };
    expect(r.error).toBeUndefined();
    expect(r.now!.cards).toBe('all debit cards');
    expect(r.now!.perMonth).toBeGreaterThan(0);
  }, 60_000); // it scans every debit card purchase in the last 12 weeks

  it('the MCP takes the savings and debit goals and any product as scope', () => {
    const create = MCP_TOOLS.find((t) => t.name === 'create_campaign')!;
    const intent = (create.inputSchema as { properties: { intent: { enum: string[]; description: string } } }).properties.intent;
    expect(intent.enum).toEqual(expect.arrayContaining(['deposits', 'salary', 'reactivate', 'autopay', 'term_deposit', 'debit_activation', 'debit_usage']));
    expect(intent.description).toMatch(/Savings accounts: deposits/);
    expect(MCP_TOOLS.find((t) => t.name === 'list_logos')!.description).toMatch(/savings account variants and debit card variants/);
  });
});
