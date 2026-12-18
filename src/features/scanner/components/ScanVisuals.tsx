import { motion, useReducedMotion } from 'motion/react';
import { CardArt } from '../../../components/exchange/CardArt';

/** The captured photo being read: a sweep across it while recognition runs. */
export function ReadingSweep({
  src,
  text = 'Reading the name, set and number…',
}: {
  src: string | null;
  text?: string;
}) {
  const reduce = useReducedMotion();
  return (
    <div className="flex flex-col items-center gap-4 py-6" role="status" aria-live="polite">
      <div className="relative w-40 overflow-hidden rounded-[10px] bg-black shadow-xl ring-1 ring-white/10">
        {src ? (
          <img src={src} alt="Captured card" className="aspect-[5/7] w-full object-cover" />
        ) : (
          <div className="aspect-[5/7] w-full bg-surface-hover" />
        )}
        {!reduce ? (
          <motion.span
            className="absolute inset-x-0 h-10 bg-gradient-to-b from-transparent via-stage-cobalt/45 to-transparent"
            animate={{ top: ['-20%', '100%'] }}
            transition={{ duration: 1.4, repeat: Infinity, ease: 'linear' }}
          />
        ) : null}
      </div>
      <p className="text-[13.5px] text-ink-secondary">{text}</p>
    </div>
  );
}

/**
 * Recognition confirmation: your photo beside the catalog card it matched,
 * with the match strength, so a wrong match is easy to spot before saving.
 */
export function MatchCompare({
  photo,
  card,
  confidence,
}: {
  photo: string | null;
  card: { name: string; image?: { small?: string; large?: string }; number?: string; set?: string };
  /** 0-1 match strength, or null when none was given: then no figure is drawn. */
  confidence: number | null;
}) {
  const reduce = useReducedMotion();
  const known = confidence != null;
  const pct = Math.round(Math.max(0, Math.min(1, confidence ?? 0)) * 100);
  const tone = pct >= 80 ? 'var(--gain)' : pct >= 50 ? 'var(--warn)' : 'var(--loss)';
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 sm:gap-5">
      <figure className="min-w-0">
        <div className="overflow-hidden rounded-[8px] bg-black ring-1 ring-rule-strong">
          {photo ? (
            <img
              src={photo}
              alt="The card as you captured it"
              className="aspect-[5/7] w-full object-cover"
            />
          ) : (
            <div className="grid aspect-[5/7] place-items-center text-[11px] text-ink-muted">
              No photo kept
            </div>
          )}
        </div>
        <figcaption className="mt-1.5 text-center text-[11.5px] text-ink-muted">
          Your photo
        </figcaption>
      </figure>
      <div className={known ? 'flex flex-col items-center gap-1.5' : 'hidden'} aria-hidden>
        <svg viewBox="0 0 60 60" className="h-14 w-14 -rotate-90">
          <circle
            cx="30"
            cy="30"
            r="25"
            fill="none"
            stroke="var(--surface-hover)"
            strokeWidth="6"
          />
          <motion.circle
            cx="30"
            cy="30"
            r="25"
            fill="none"
            stroke={tone}
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={2 * Math.PI * 25}
            initial={{
              strokeDashoffset: reduce ? 2 * Math.PI * 25 * (1 - pct / 100) : 2 * Math.PI * 25,
            }}
            animate={{ strokeDashoffset: 2 * Math.PI * 25 * (1 - pct / 100) }}
            transition={{ duration: 0.8, ease: [0.2, 0.8, 0.2, 1] }}
          />
        </svg>
        <span className="font-mono text-[13px] font-medium tabular-nums" style={{ color: tone }}>
          {pct}%
        </span>
      </div>
      <figure className="min-w-0">
        <motion.div
          initial={reduce ? false : { opacity: 0, x: 16 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.35 }}
        >
          <CardArt
            card={{
              name: card.name,
              images: card.image,
              number: card.number,
              set: { name: card.set ?? '' },
            }}
            size="large"
          />
        </motion.div>
        <figcaption className="mt-1.5 text-center text-[11.5px] text-ink-muted">
          Catalog match
        </figcaption>
      </figure>
    </div>
  );
}
