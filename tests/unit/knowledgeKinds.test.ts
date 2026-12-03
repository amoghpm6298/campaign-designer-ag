// Knowledge Base as notes (Nimit, 2026-12-03): kinds (about the bank, definition, playbook, note) and an on/off
// switch. The designer reads it all through knowledgeForPrompt: kinds get their own sections, switched-off notes and
// documents are never sent, and a knowledge base with neither reads exactly as before.
import { describe, expect, it } from 'vitest';
import { knowledgeForPrompt } from '../../server/knowledge';
import { applyOverrides, emptyOverrides } from '../../src/designer/knowledgeStore';
import type { KnowledgeBase } from '../../src/designer/types';

const seed: KnowledgeBase = {
  version: 't',
  entries: [
    { id: 'm1', category: 'Market', label: 'UPI', value: 'Most small payments go by UPI.', source: 's', status: 'verified' },
    { id: 'p1', category: 'Preferences', label: 'Control group', value: '10', source: 's', status: 'verified' },
  ],
};

describe('knowledge kinds and the on/off switch', () => {
  it('with no kinds and nothing switched off, the designer reads exactly what it read before', () => {
    const plain = knowledgeForPrompt(applyOverrides(seed, emptyOverrides()));
    expect(plain).toBe(['## Market', '- UPI: Most small payments go by UPI. [status: verified]', '## Preferences', '- Control group: 10 [status: verified]'].join('\n'));
  });

  it('about the bank, definitions and playbooks come first, each in its own section', () => {
    const o = {
      ...emptyOverrides(),
      added: [
        { id: 'd1', category: 'Definitions', label: 'Dormant', value: 'No card spend in 90 days.', source: 'your team', status: 'authoritative' as const, kind: 'definition' as const },
        { id: 'k1', category: 'Playbooks', label: 'Festive', value: 'Launch 10 days early.', source: 'your team', status: 'authoritative' as const, kind: 'playbook' as const },
        { id: 'a1', category: 'About the bank', label: 'Who we are', value: 'A digital-first bank.', source: 'your team', status: 'authoritative' as const, kind: 'about' as const },
      ],
    };
    const p = knowledgeForPrompt(applyOverrides(seed, o));
    expect(p.indexOf('## About the bank')).toBe(0);
    expect(p).toMatch(/## Definitions[^\n]*\n- Dormant: No card spend in 90 days\./);
    expect(p).toMatch(/## Playbooks[^\n]*\n### Festive\nLaunch 10 days early\./);
    expect(p.indexOf('## Market')).toBeGreaterThan(p.indexOf('## Playbooks'));
  });

  it('a switched-off note or document stays on the page but is never sent', () => {
    const o = { ...emptyOverrides(), off: ['m1', 'doc1'], documents: [{ id: 'doc1', filename: 'brand.md', scope: 'shared', sizeBytes: 5, uploadedAt: '2026-12-03', status: 'ready' as const, text: 'Be warm.' }] };
    const kb = applyOverrides(seed, o);
    expect(kb.entries.find((e) => e.id === 'm1')?.off).toBe(true);
    const p = knowledgeForPrompt(kb);
    expect(p).not.toContain('UPI');
    expect(p).not.toContain('Be warm');
    expect(p).toContain('Control group');
  });
});
