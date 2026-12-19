/**
 * Where focus goes when a dialog closes: back to the control that opened it,
 * or, when that control has left the page (a row that was removed, a menu that
 * closed), to the main content instead of dropping to the document body.
 */
export function returnFocusTarget(opener: Element | null): HTMLElement | null {
  if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) {
    return opener;
  }
  return document.getElementById('main-content');
}
