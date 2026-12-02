import React, { useMemo, useState } from 'react';
import type { CoreResultDTO, CoreStrategy } from '@sixseven/contracts';
import { Badge } from '../../components/Badge';
import type { ConfluenceSummary } from '../confluence/confluenceTypes';
import { buildNarrative } from './explainerText';

export interface AiExplainerDrawerProps {
  symbol: string;
  strategy: CoreStrategy;
  results: readonly CoreResultDTO[];
  summary: ConfluenceSummary | null;
  defaultOpen?: boolean;
}

/** Panel cualitativo IA_EXPLAINER: narrativa estructurada, leyenda regulatoria y cero voto en la confluencia. */
export const AiExplainerDrawer: React.FC<AiExplainerDrawerProps> = ({ symbol, strategy, results, summary, defaultOpen = true }) => {
  const [open, setOpen] = useState(defaultOpen);
  const narrative = useMemo(() => buildNarrative(symbol, strategy, results, summary), [symbol, strategy, results, summary]);
  return (
    <aside aria-label="IA_EXPLAINER" className="rounded-lg border border-ss-border bg-ss-panel" data-testid="ai-explainer">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="text-sm font-semibold text-ss-text">Explicación cualitativa (IA_EXPLAINER)</span>
        <Badge variant="outline" size="sm">voto en confluencia: {narrative.confluenceVote}</Badge>
      </button>
      {open && (
        <div className="space-y-3 border-t border-ss-border px-4 py-3 text-sm">
          <p className="font-medium text-ss-text" data-testid="explainer-headline">{narrative.headline}</p>
          {narrative.sections.map((s) => (
            <section key={s.title}>
              <h4 className="text-xs tabular-nums uppercase tracking-wider text-ss-brand">{s.title}</h4>
              <ul className="mt-1 list-disc pl-5 space-y-1 text-ss-muted">
                {s.lines.map((line, i) => <li key={i}>{line}</li>)}
              </ul>
            </section>
          ))}
          <p className="rounded border border-ss-warning/40 bg-ss-warning/10 px-3 py-2 text-xs text-ss-warning" role="note" data-testid="regulatory-notice">
            {narrative.notice}
          </p>
        </div>
      )}
    </aside>
  );
};
