import { RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { FallbackId, ReadinessView } from '../readiness';

const FALLBACK_COPY: Record<Exclude<FallbackId, 'manual-lookup'>, string> = {
  'typed-details': 'Type the number or name below',
  'local-checks': 'Photos are checked for blur and glare here',
  'resume-later': 'Photos stay in this tab until you send them',
};

/**
 * The readiness message both the scanner and the grading page show. Says what
 * works and what to do instead; setup detail sits behind "Service details".
 */
export function ReadinessNotice({
  view,
  checking,
  onRefresh,
  className = '',
}: {
  view: ReadinessView;
  checking: boolean;
  onRefresh: () => void;
  className?: string;
}) {
  if (view.level === 'ready' || view.level === 'checking') return null;
  const unavailable = view.level === 'unavailable';
  const notes = view.fallbacks.filter((f): f is Exclude<FallbackId, 'manual-lookup'> => {
    return f !== 'manual-lookup';
  });

  return (
    <section
      role="status"
      aria-live="polite"
      data-readiness={view.code}
      className={`border-l-2 py-2 pl-3 ${unavailable ? 'border-warn' : 'border-border-strong'} ${className}`}
    >
      <p className="text-[14px] font-medium text-ink-primary">{view.title}</p>
      <p className="mt-0.5 max-w-[64ch] text-[13px] text-ink-secondary">{view.body}</p>

      {notes.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-meta text-ink-muted">
          {notes.map((id) => (
            <li key={id}>{FALLBACK_COPY[id]}</li>
          ))}
        </ul>
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        {view.fallbacks.includes('manual-lookup') && (
          <Link to="/browse" className="btn-secondary h-8 text-[12.5px]">
            Look up a card by name
          </Link>
        )}
        <button
          type="button"
          onClick={onRefresh}
          disabled={checking}
          className="btn-ghost h-8 text-[12.5px]"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${checking ? 'animate-spin motion-reduce:animate-none' : ''}`}
            aria-hidden
          />
          {checking ? 'Checking' : 'Check again'}
        </button>
      </div>

      {view.diagnostics.length > 0 && (
        <details className="mt-2 text-meta text-ink-muted">
          <summary className="cursor-pointer select-none hover:text-ink-secondary">
            Service details
          </summary>
          <dl className="mt-2 grid max-w-[64ch] grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
            {view.diagnostics.map((line) => (
              <div key={line.label} className="contents">
                <dt className="text-ink-secondary">{line.label}</dt>
                <dd className={line.ok === false ? 'text-ink-primary' : undefined}>{line.value}</dd>
              </div>
            ))}
          </dl>
          {view.operatorNote && (
            <p className="mt-2 max-w-[64ch]">Running this yourself: {view.operatorNote}</p>
          )}
        </details>
      )}
    </section>
  );
}
