import { prefersReducedMotion } from '../../components/exchange/motion';
import { extensionNav, type ResearchExtensionProps } from './extensions';

/** Built-in sections in reading order, with registered extensions placed between them. */
export function pageNav(
  game: ResearchExtensionProps['game']
): Array<{ id: string; label: string }> {
  const ext = extensionNav(game);
  const at = (placement: string) =>
    ext.filter((e) => e.placement === placement).map((e) => ({ id: e.anchor, label: e.title }));
  return [
    { id: 'sheet', label: 'Prints' },
    { id: 'seller', label: 'Seller’s price' },
    ...at('after-seller'),
    { id: 'history', label: 'Observed prices' },
    ...at('after-history'),
    { id: 'grading', label: 'Grading' },
    { id: 'sales', label: 'Sales' },
    ...at('after-evidence'),
    ...(game === 'onepiece' ? [] : [{ id: 'research', label: 'Recommendation' }]),
    { id: 'details', label: 'Details' },
    ...at('end'),
  ];
}

/**
 * Jump to a section without adding history entries: the hash is replaced, so
 * Back from anywhere on the page returns to search (where scroll memory puts
 * you back on the row you came from) instead of stepping through anchors.
 * Focus moves to the section heading so keyboard and screen-reader users land
 * where sighted users do.
 */
export function goToSection(id: string): boolean {
  const target = document.getElementById(id);
  if (!target) return false;
  target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  const heading = target.querySelector<HTMLElement>('h2, h3') ?? target;
  if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
  heading.focus({ preventScroll: true });
  const url = `${window.location.pathname}${window.location.search}#${id}`;
  window.history.replaceState(window.history.state, '', url);
  return true;
}
