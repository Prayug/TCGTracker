import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { snippetSegments, type SnippetValues } from './snippet';

/**
 * A short statement built from supported data, with a link to the exact rows
 * behind it: "Your set rose {change}. {name} contributed {amount}." It renders
 * nothing when any value is missing, when a placeholder has no value, or when
 * `rows` is 0, so a screen never shows a sentence it cannot back.
 */
export function EvidenceSnippet({
  template,
  values,
  to,
  rowsLabel,
  rows,
  className,
}: {
  /** Sentence with `{placeholders}`. */
  template: string;
  /** One value per placeholder, already formatted for reading ("+$12.40", "3"). */
  values: SnippetValues;
  /** Where the contributing rows are listed (a filtered ledger, an anchor on the page). */
  to: string;
  /** Link text naming the rows: "See the 3 cards". */
  rowsLabel: string;
  /** How many rows back the statement. 0 hides it; omit when the values imply it. */
  rows?: number;
  className?: string;
}) {
  if (rows != null && !(rows > 0)) return null;
  const segments = snippetSegments(template, values);
  if (!segments) return null;
  const linkClass =
    'ml-2 inline-flex items-center gap-1 whitespace-nowrap text-accent underline-offset-2 hover:underline';
  const label = (
    <>
      {rowsLabel}
      <ArrowRight className="h-3.5 w-3.5" aria-hidden />
    </>
  );
  return (
    <p className={cn('max-w-[68ch] text-[14px] leading-snug text-ink-secondary', className)}>
      {segments.map((s, i) =>
        s.value ? (
          <span key={i} className="font-mono tabular-nums text-ink-primary">
            {s.text}
          </span>
        ) : (
          <span key={i}>{s.text}</span>
        )
      )}
      {to.startsWith('#') ? (
        <a href={to} className={linkClass}>
          {label}
        </a>
      ) : (
        <Link to={to} className={linkClass}>
          {label}
        </Link>
      )}
    </p>
  );
}
