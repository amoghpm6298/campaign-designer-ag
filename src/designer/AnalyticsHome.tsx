// Analytics, across everything: one place to ask questions of the bank's offers,
// flows and campaigns ("Which offer drove the most first purchases on ACE?").
// Work in progress: the page shows where it is going; nothing answers yet.
// (Each flow and campaign already has its own Analytics tab.)
import { TrendingUp } from 'lucide-react';
import type { Tenant } from './types';

const EXAMPLES = [
  'Which offer brought the most first purchases on ACE this quarter?',
  'How are my always-on flows doing against their targets?',
  'Which campaigns are worth turning into flows?',
  'Where is offer spend going, by card?',
];

export function AnalyticsHome({ tenant }: { tenant: Tenant | null }) {
  return (
    <div className="cd-page ah">
      <div className="cd-page-head">
        <div>
          <h1 className="ah-title">
            <TrendingUp className="ah-spark" aria-hidden="true" /> Analytics <span className="ah-soon">Coming soon</span>
          </h1>
          <p className="cd-lede">
            Ask anything about {tenant?.displayName ?? 'the bank'}'s offers, flows and campaigns, across every card, and get the answer with the data behind it.
          </p>
        </div>
      </div>
      <div className="ah-ask" aria-disabled="true">
        <TrendingUp aria-hidden="true" />
        <input disabled placeholder="Ask a question about your offers, flows and campaigns…" />
      </div>
      <div className="ah-examples">
        <span>For example</span>
        {EXAMPLES.map((q) => (
          <span key={q} className="ah-chip">
            {q}
          </span>
        ))}
      </div>
      <p className="ah-note">Each flow and campaign already has its own Analytics tab, next to its canvas.</p>
    </div>
  );
}
