import { Suspense, lazy, useMemo, type ComponentType } from 'react';
import { useParams } from 'react-router-dom';

/**
 * Dev-only harness for page compositions.
 *
 *   /dev/compose/<variant>/home
 *   /dev/compose/<variant>/card/<cardId>
 *
 * Each variant lives in ./<variant>/Home.tsx and ./<variant>/Card.tsx with a
 * default export. Only direction C ("the contact sheet", ./c) remains: it is
 * the reference design for Home and card research. The rejected directions A
 * and B were removed. This route is never registered in a production build.
 */
const modules = import.meta.glob<{ default: ComponentType<{ cardId?: string }> }>(
  './*/{Home,Card}.tsx'
);

export function CompositionRoute() {
  const { variant = '', screen = 'home', id } = useParams();
  const file = `./${variant}/${screen === 'card' ? 'Card' : 'Home'}.tsx`;
  const Component = useMemo(() => {
    const loader = modules[file];
    return loader ? lazy(loader) : null;
  }, [file]);

  if (!Component) {
    return (
      <div className="p-8 text-sm text-ink-secondary">
        No composition at <code>{file}</code>. Available:{' '}
        {Object.keys(modules).join(', ') || 'none'}
      </div>
    );
  }
  return (
    <Suspense fallback={<div className="p-8 text-sm text-ink-muted">Loading composition</div>}>
      <Component cardId={id} />
    </Suspense>
  );
}
