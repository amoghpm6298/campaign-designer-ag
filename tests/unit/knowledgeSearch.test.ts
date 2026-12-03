// Knowledge search for the Journey and Campaign agents (Nimit, 2026-12-03), modelled on the propensity agent's:
// BM25 + embeddings + title keywords fused by RRF, a bank glossary, a relevance gate; general notes and documents are
// listed by title in the designer's instructions and found with search_knowledge / read_knowledge. Embeddings are
// switched off here (KNOWLEDGE_EMBEDDINGS=off) so the tests run in milliseconds and do not need the model.
import { beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'cd-kb-'));
process.env.KNOWLEDGE_DIR = dir;
process.env.KNOWLEDGE_EMBEDDINGS = 'off';

let ks: typeof import('../../server/knowledgeSearch');
let kb: typeof import('../../server/knowledgeOverrides');
beforeAll(async () => {
  ks = await import('../../server/knowledgeSearch');
  kb = await import('../../server/knowledgeOverrides');
});

describe('knowledge search', () => {
  it('BM25 ranks the document that uses the query words most', () => {
    const s = ks.bm25([['diwali', 'spend', 'peak'], ['salary', 'day'], ['diwali', 'diwali', 'festive']], ['diwali']);
    expect(s[1]).toBe(0);
    expect(s[2]).toBeGreaterThan(s[0]);
  });

  it('the glossary widens a query: dormant also means inactive and inoperative; AMB means average balance', () => {
    expect(ks.expandQuery('dormant customers')).toEqual(expect.arrayContaining(['inactive', 'inoperative']));
    expect(ks.expandQuery('AMB')).toEqual(expect.arrayContaining(['average', 'balance']));
    expect(ks.expandQuery('idle money')).not.toContain('dormant');
  });

  it('finds the right general note, and nothing for a question the knowledge base cannot answer', async () => {
    const top = async (q: string) => (await ks.searchKnowledge('TEN-YES', q, 1))[0]?.id;
    expect(await top('Diwali timing')).toBe('market-seasonality');
    expect(await top('UPI competition')).toBe('market-competing-for-spend');
    expect(await top('fixed deposit idle money')).toBe('savings-accounts-idle-money-and-term-deposits');
    expect(await ks.searchKnowledge('TEN-YES', 'cricket world cup')).toEqual([]);
  });

  it('never returns a switched-off note, nor one the designer always reads (definitions, playbooks, settings)', async () => {
    writeFileSync(join(dir, 'TEN-YES.json'), JSON.stringify({ overrides: {}, added: [], hidden: [], documents: [], off: ['market-seasonality'] }));
    const ids = (await ks.searchKnowledge('TEN-YES', 'Diwali festive season timing', 10)).map((h) => h.id);
    expect(ids).not.toContain('market-seasonality');
    expect((await ks.searchKnowledge('TEN-YES', 'inoperative accounts', 10)).map((h) => h.id)).not.toContain('savings-accounts-inoperative-accounts-rbi-');
    writeFileSync(join(dir, 'TEN-YES.json'), JSON.stringify({ overrides: {}, added: [], hidden: [], documents: [], off: [] }));
  });

  it('finds a passage deep inside a long uploaded document, and reads the whole document by id', async () => {
    const text = `${'Brand basics. '.repeat(400)}Our customers in Pune prefer Marathi greetings on WhatsApp.`;
    writeFileSync(join(dir, 'TEN-YES.json'), JSON.stringify({ overrides: {}, added: [], hidden: [], off: [], documents: [{ id: 'doc-1', filename: 'regional.md', scope: 'shared', sizeBytes: text.length, uploadedAt: '2026-12-03', status: 'ready', text }] }));
    const hit = (await ks.searchKnowledge('TEN-YES', 'Marathi greetings Pune'))[0];
    expect(hit.kind).toBe('document');
    expect(hit.id).toMatch(/^doc-1#[1-9]/);
    expect(ks.readKnowledge('TEN-YES', [hit.id]).found[0].text.length).toBe(text.length);
    writeFileSync(join(dir, 'TEN-YES.json'), JSON.stringify({ overrides: {}, added: [], hidden: [], documents: [], off: [] }));
  });

  it("the designer reads definitions and playbooks in full, and the general notes as a contents list to search", () => {
    const block = ks.knowledgeForDesigner(kb.knowledgeFor('TEN-YES'), 'TEN-YES');
    expect(block).toMatch(/## Definitions/);
    expect(block).toMatch(/## Playbooks/);
    expect(block).toMatch(/## More in the knowledge base: search it/);
    expect(block).toMatch(/- Seasonality \(Market\) \[market-seasonality\]/);
    expect(block).not.toContain('peak of discretionary card spend');
    expect(block).toMatch(/Quiet hours/);
  });
});

describe('events: the payload key', () => {
  it('an event filter accepts an attribute by its JSON key as well as its name', async () => {
    const { attributeKey } = await import('../../server/eventLibrary');
    expect(attributeKey('pre-approved amount')).toBe('pre_approved_amount');
    const { eventEntry } = await import('../../server/agent/tools');
    const r = eventEntry('TEN-YES', { event: 'Pre-approved Loan Viewed', where: [{ attribute: 'pre_approved_amount', operator: 'at least', value: 100000 }] });
    expect('entry' in r).toBe(true);
    if ('entry' in r) expect(JSON.stringify(r.entry)).toContain('pre-approved amount');
  });
});
