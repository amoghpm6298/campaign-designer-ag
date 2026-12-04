// The agent on an open benefit or offer (Nimit, 2026-12-04): focused on that one item, in context and tools. No model calls.
import { describe, it, expect } from 'vitest';
import { ITEM_TOOLSETS, itemToolsFor } from '../../server/analyst/agent';

describe('item agent', () => {
  it('has no list of everything and cannot create new items; benefits and offers keep separate sets', () => {
    for (const tab of ['benefits', 'offers'] as const) {
      const names = itemToolsFor(tab).map((t) => t.name);
      expect(names).not.toContain('list_items');
      expect(names).not.toContain('draft_item');
      expect(names).toContain('draft_change');
      expect(names).toEqual(ITEM_TOOLSETS[tab]);
    }
    expect(ITEM_TOOLSETS.benefits).toContain('estimate_change');
    expect(ITEM_TOOLSETS.offers).toContain('suggest_for');
  });

  it("never asks for the item's id: it is filled in with the open item", () => {
    const change = itemToolsFor('benefits').find((t) => t.name === 'draft_change')!;
    expect(Object.keys(change.input_schema.properties as object)).not.toContain('id');
    expect((change.input_schema as { required?: string[] }).required).toEqual(['change']);
    const est = itemToolsFor('benefits').find((t) => t.name === 'estimate_change')!;
    expect(Object.keys(est.input_schema.properties as object)).not.toContain('benefitId');
  });
});
