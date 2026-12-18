import { useMemo } from 'react';
import { FamilyScale, PrintStrip } from '../../components/exchange/PrintStrip';
import { toPrintFrame, useFamily, usePokemonSets, type AnyCard } from '../print-family';
import { pickFor, selectedFrameKey, type SheetPick } from './sheetPick';

/**
 * The contact strip for card research: this print's finishes, its graded
 * holders and the other prints of the card, numbered, filed by set, and every
 * priced frame on one scale. Choosing a finish swaps the whole reading;
 * another print opens its own research; a holder goes to its sales.
 */
export function ResearchSheet({
  card,
  finishKey,
  onPick,
}: {
  card: AnyCard;
  finishKey: string | null;
  onPick: (pick: SheetPick) => void;
}) {
  const family = useFamily(card.id, card);
  const sets = usePokemonSets(!family.isOnePiece);
  const frames = useMemo(
    () => family.siblings.map((s) => toPrintFrame(s, sets)),
    [family.siblings, sets]
  );
  const selected = selectedFrameKey(family.siblings, card.id, finishKey);

  if (family.status === 'loading' && frames.length === 0) {
    return (
      <div className="skeleton h-40 w-full rounded" aria-label="Loading the prints of this card" />
    );
  }
  if (!selected || frames.length === 0) {
    return (
      <p className="text-[13.5px] text-ink-secondary">
        No other finishes, prints or graded holders are on file for this card.
      </p>
    );
  }

  const choose = (key: string) => {
    const s = family.siblings.find((x) => x.key === key);
    const pick = s ? pickFor(s, card.id) : null;
    if (pick) onPick(pick);
  };
  const counts = {
    finish: family.siblings.filter((s) => s.kind === 'finish').length,
    grade: family.siblings.filter((s) => s.kind === 'grade').length,
    print: family.siblings.filter((s) => s.kind === 'print' && s.card.id !== card.id).length,
  };
  const summary = [
    counts.finish ? `${counts.finish} raw finish${counts.finish === 1 ? '' : 'es'}` : '',
    counts.grade ? `${counts.grade} graded holder${counts.grade === 1 ? '' : 's'}` : '',
    counts.print ? `${counts.print} other print${counts.print === 1 ? '' : 's'}` : '',
  ]
    .filter(Boolean)
    .join(', ');
  const priced = frames.filter((f) => f.price != null && f.price > 0).length;

  return (
    <div className="space-y-6">
      <p className="text-meta text-ink-muted">
        {frames.length} frame{frames.length === 1 ? '' : 's'}
        {summary ? `: ${summary}` : ''}.{' '}
        {[
          counts.finish > 1 ? 'A finish swaps the price, receipt and history together.' : '',
          counts.print ? 'Another print opens its own page.' : '',
          counts.grade ? 'A graded holder opens its sales.' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      </p>
      <PrintStrip
        frames={frames}
        selectedKey={selected}
        onSelect={choose}
        pending={family.pending}
        label={`Finishes, prints and graded holders of ${card.name}`}
      />
      {priced >= 2 ? (
        <FamilyScale frames={frames} selectedKey={selected} onSelect={choose} />
      ) : null}
    </div>
  );
}
