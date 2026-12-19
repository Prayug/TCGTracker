import type { AdviceStance, FrozenRecord, ResearchReceipt } from './types';

/** The call a frozen record carries: what the screen said, else the engine's own stance. */
export function stanceOf(record: Pick<FrozenRecord, 'payload'>): AdviceStance {
  const said = record.payload.said?.recommendation?.stance;
  if (said === 'buy' || said === 'pass' || said === 'withheld') return said;
  const stance = record.payload.view.entry.stance;
  return stance === 'at_or_below_entry' ? 'buy' : stance === 'above_entry' ? 'pass' : 'withheld';
}

/**
 * A research receipt built field by field from a frozen record. It is an
 * allow-list: nothing about an account, a price paid, a target, a reason or a
 * collection can reach it, because none of those fields is read here.
 */
export function buildResearchReceipt(
  record: Pick<FrozenRecord, 'id' | 'sha256' | 'createdAt' | 'asOfDay' | 'payload'>
): ResearchReceipt {
  const view = record.payload.view;
  const printed = view.quote.receipt.print;
  const recommendation = record.payload.said?.recommendation;
  return {
    kind: 'research-receipt/1',
    recordId: record.id,
    sha256: record.sha256,
    frozenAt: record.createdAt,
    asOfDay: record.asOfDay,
    print: {
      game: view.print.game,
      cardId: view.print.cardId,
      finish: view.print.finish,
      name: printed.name,
      setName: printed.setName,
      number: printed.number,
    },
    quote: {
      line: view.quote.receipt.line.text,
      amountCents: view.quote.amountCents,
      kind: view.quote.kind,
      feed: view.quote.feed,
      freshness: view.quote.freshness,
      observedDay: view.quote.observedDay,
      traceRef: view.quote.traceRef,
    },
    forecast: view.forecast,
    entry: view.entry,
    uncertainty: view.uncertainty,
    gradePremium: view.gradePremium,
    peers: view.peers,
    evidence: view.evidence,
    gaps: view.gaps,
    recommendation: {
      stance: stanceOf(record),
      label: typeof recommendation?.label === 'string' ? recommendation.label : null,
      warnings: Array.isArray(recommendation?.warnings)
        ? recommendation.warnings.filter((w): w is string => typeof w === 'string')
        : [],
    },
    versions: view.versions,
    dataFingerprint: view.dataFingerprint,
  };
}
