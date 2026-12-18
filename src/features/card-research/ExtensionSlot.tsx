import { Component, Suspense, lazy, useMemo, useState, type ReactNode } from 'react';
import { SectionHeader } from '../../components/exchange/Section';
import { ErrorState, LoadingRows } from '../../components/exchange/States';
import {
  RESEARCH_EXTENSIONS,
  extensionsFor,
  type ResearchExtension,
  type ResearchExtensionProps,
  type ResearchPlacement,
} from './extensions';

interface BoundaryProps {
  title: string;
  /** Identity of the print on screen; a new print clears a failure. */
  resetKey: string;
  onRetry: () => void;
  children: ReactNode;
}

class ExtensionBoundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error(`Card research section "${this.props.title}" failed`, error);
  }

  componentDidUpdate(prev: BoundaryProps) {
    if (prev.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false });
  }

  render() {
    if (this.state.failed) {
      return (
        <ErrorState
          title={`${this.props.title} didn’t load`}
          onRetry={() => {
            this.setState({ failed: false });
            this.props.onRetry();
          }}
        >
          The rest of this page is unaffected.
        </ErrorState>
      );
    }
    return this.props.children;
  }
}

function LazyBody({ ext, context }: { ext: ResearchExtension; context: ResearchExtensionProps }) {
  const Body = useMemo(() => lazy(ext.load), [ext]);
  return <Body {...context} />;
}

function ExtensionSection({
  ext,
  context,
}: {
  ext: ResearchExtension;
  context: ResearchExtensionProps;
}) {
  // A rejected lazy import stays rejected: a retry remounts LazyBody with a fresh lazy().
  const [attempt, setAttempt] = useState(0);
  const resetKey = `${context.cardId}\u0001${context.finish ?? ''}`;
  return (
    <section
      id={ext.anchor}
      aria-labelledby={`${ext.anchor}-h`}
      className="scroll-mt-32"
      data-extension={ext.id}
    >
      <SectionHeader id={`${ext.anchor}-h`} title={ext.title} />
      <div className="mt-3">
        <ExtensionBoundary
          title={ext.title}
          resetKey={resetKey}
          onRetry={() => setAttempt((n) => n + 1)}
        >
          <Suspense fallback={<LoadingRows rows={2} label={`Loading ${ext.title.toLowerCase()}`} />}>
            <LazyBody key={attempt} ext={ext} context={context} />
          </Suspense>
        </ExtensionBoundary>
      </div>
    </section>
  );
}

/** Renders the registered sections for one placement. */
export function ExtensionSlot({
  placement,
  context,
  registry = RESEARCH_EXTENSIONS,
}: {
  placement: ResearchPlacement;
  context: ResearchExtensionProps;
  registry?: readonly ResearchExtension[];
}) {
  const items = useMemo(
    () => extensionsFor(placement, context.game, registry),
    [placement, context.game, registry]
  );
  if (items.length === 0) return null;
  return (
    <>
      {items.map((ext) => (
        <ExtensionSection key={ext.id} ext={ext} context={context} />
      ))}
    </>
  );
}
