import { RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { CapabilityLine, FallbackId, ReadinessView } from '../readiness';

const STATE_WORD: Record<CapabilityLine['state'], string> = {
  ready: 'Ready',
  limited: 'Limited',
  off: 'Off',
  unknown: 'Unknown',
};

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
  capabilities = [],
  className = '',
}: {
  view: ReadinessView;
  checking: boolean;
  onRefresh: () => void;
  /** One line per capability (capabilityLines), shown whenever something is not ready. */
  capabilities?: CapabilityLine[];
  className?: string;
}) {
  if (view.level === 'checking') return null;
  if (view.level === 'ready') {
    // Everything this page needs works; the per-capability lines stay one tap away.
    if (capabilities.length === 0) return null;
    const limited = capabilities.filter((line) => line.state !== 'ready');
    return (
      <details className={`text-meta text-ink-muted ${className}`} data-readiness="ok">
        <summary className="flex min-h-[44px] cursor-pointer select-none items-center hover:text-ink-secondary sm:min-h-0">
          {limited.length === 0
            ? 'Photo service ready'
            : `Photo service ready · ${limited.map((line) => line.label.toLowerCase()).join(', ')} limited`}
        </summary>
        <CapabilityList lines={capabilities} />
      </details>
    );
  }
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

      {capabilities.length > 0 && <CapabilityList lines={capabilities} />}

      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        {view.fallbacks.includes('manual-lookup') && (
          <Link to="/browse" className="btn-secondary h-11 sm:h-8 text-[12.5px]">
            Look up a card by name
          </Link>
        )}
        <button
          type="button"
          onClick={onRefresh}
          disabled={checking}
          className="btn-ghost h-11 sm:h-8 text-[12.5px]"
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

/** One line per capability: what it is, whether it works now, and why not. */
function CapabilityList({ lines }: { lines: CapabilityLine[] }) {
  return (
    <dl
      className="mt-2.5 max-w-[64ch] divide-y divide-rule border-y border-rule text-[13px]"
      aria-label="What works right now"
    >
      {lines.map((line, i) => (
        <div
          key={line.key}
          data-capability={line.key}
          data-state={line.state}
          className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 py-1.5 sm:grid-cols-[13rem_4.5rem_minmax(0,1fr)]"
        >
          <dt className="text-ink-primary">{line.label}</dt>
          <dd
            className={`text-right sm:text-left ${
              line.state === 'ready'
                ? 'text-ink-secondary'
                : line.state === 'off'
                  ? 'font-medium text-ink-primary'
                  : 'text-ink-muted'
            }`}
          >
            {STATE_WORD[line.state]}
          </dd>
          {/* On a phone a reason repeated from the line above is left out. */}
          <dd
            className={`col-span-2 text-meta text-ink-muted sm:col-span-1 ${
              i > 0 && lines[i - 1].detail === line.detail ? 'hidden sm:block' : ''
            }`}
          >
            {line.detail}
          </dd>
        </div>
      ))}
    </dl>
  );
}
