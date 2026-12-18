import type { PokemonCard } from '../../../types/pokemon';
import {
  centsToDollars,
  describeScopeSlots,
  scopeLabel,
  totalsOf,
  type ScopeSummary,
  type ScopeTotals,
  type SlotStatus,
} from './setScope';
import { slotDisplayName, type SetSlotView } from './setView';

/** The card to save for a slot: the catalog card in that slot's finish, at that slot's price. */
export function slotCard(view: SetSlotView): PokemonCard {
  const { card, slot, variantKey } = view;
  return {
    ...card,
    types: card.types ?? [],
    ...(variantKey ? { preferredVariant: variantKey } : {}),
    marketPrice: slot.priceCents != null ? centsToDollars(slot.priceCents) : undefined,
  };
}

/** 798499 → "$7,984.99". */
export function moneyText(cents: number): string {
  const whole = Math.trunc(cents / 100).toLocaleString('en-US');
  const part = Math.abs(cents % 100);
  return `$${whole}.${part < 10 ? '0' : ''}${part}`;
}

/** "365 missing · $7,984.99 to complete · 360 of 365 priced", the same line everywhere. */
export function missingLine(summary: ScopeSummary): string {
  if (summary.required === 0) return 'This scope asks for nothing in this set';
  if (summary.missing === 0) return `Complete: all ${summary.required} slots owned`;
  const cost =
    summary.missingPricedCount === 0
      ? 'no price for any of them'
      : `${summary.costIsComplete ? '' : 'at least '}${moneyText(summary.missingCostCents)} to complete`;
  return `${summary.missing} missing · ${cost} · ${summary.missingPricedCount} of ${summary.missing} priced`;
}

/**
 * The set wishlist under a scope: "Master set: 12 wanted · 2 owned · 10
 * missing · $84.20 to buy · 9 of 10 priced". Same counts, cost and coverage
 * rules as the scope, over the wanted slots only.
 */
export function wantedLine(label: string, wanted: ScopeTotals): string {
  if (wanted.required === 0) return `${label}: nothing wanted`;
  const head = `${label}: ${wanted.required} wanted · ${wanted.owned} owned · ${wanted.missing} missing`;
  if (wanted.missing === 0) return head;
  const cost =
    wanted.missingPricedCount === 0
      ? 'no price for any of them'
      : `${wanted.missingUnpricedCount > 0 ? 'at least ' : ''}${moneyText(wanted.missingCostCents)} to buy`;
  return `${head} · ${cost} · ${wanted.missingPricedCount} of ${wanted.missing} priced`;
}

/** One line a binder or note can carry so the scope travels with the hand-off. */
export function scopeHandoffNote(summary: ScopeSummary): string {
  return `${scopeLabel(summary.scope)} (${describeScopeSlots(summary)}): ${summary.owned} of ${summary.required} owned · ${missingLine(summary)}`;
}

export interface BinderDraft {
  name: string;
  game: string;
  themeDescription: string;
  budgetCents?: number;
  slots: {
    pageNumber: number;
    slotPosition: number;
    cardId: string;
    cardSnapshot: string;
    marketPriceCents?: number;
  }[];
}

/**
 * The note a binder of part of a scope carries: "Master set, what $50.00
 * buys, cheapest first: 12 pockets · 0 owned · 12 missing · $49.10 to buy ·
 * 12 of 12 priced". Counts and cost are that part's own, by the scope's rules.
 */
export function partHandoffNote(summary: ScopeSummary, part: string, totals: ScopeTotals): string {
  const head = `${scopeLabel(summary.scope)}, ${part}: ${totals.required} ${totals.required === 1 ? 'pocket' : 'pockets'} · ${totals.owned} owned · ${totals.missing} missing`;
  if (totals.missing === 0) return head;
  const cost =
    totals.missingPricedCount === 0
      ? 'no price for any of them'
      : `${totals.missingUnpricedCount > 0 ? 'at least ' : ''}${moneyText(totals.missingCostCents)} to buy`;
  return `${head} · ${cost} · ${totals.missingPricedCount} of ${totals.missing} priced`;
}

/**
 * A binder with one pocket per slot of the scope, in the order given. A
 * reverse holo or parallel gets its own pocket next to its numbered card.
 * With `part` (a budget plan, a rarest gap) the binder holds only those
 * slots, and its name, note and budget describe that part, not the scope.
 */
export function binderDraftForScope(input: {
  setName: string;
  game: 'pokemon' | 'onepiece';
  summary: ScopeSummary;
  statuses: SlotStatus[];
  viewBySlot: ReadonlyMap<string, SetSlotView>;
  part?: string;
}): BinderDraft {
  const { setName, game, summary, statuses, viewBySlot, part } = input;
  const slots: BinderDraft['slots'] = [];
  for (const status of statuses) {
    const view = viewBySlot.get(status.slot.slotId);
    if (!view) continue;
    const { card, slot, variantKey } = view;
    slots.push({
      pageNumber: 1,
      slotPosition: slots.length,
      cardId: slot.cardId,
      cardSnapshot: JSON.stringify({
        cardId: slot.cardId,
        cardName: slotDisplayName(view),
        // The exact print: a pocket for a reverse holo is not the card's standard pocket.
        finish: variantKey,
        setId: card.set?.id ?? '',
        setName: card.set?.name ?? setName,
        cardNumber: card.number ?? '',
        rarity: card.rarity ?? '',
        types: '',
        imageSmall: card.images?.small || null,
        imageLarge: card.images?.large || null,
        marketPrice: slot.priceCents != null ? centsToDollars(slot.priceCents) : null,
        score: 0,
        owned: status.owned,
      }),
      ...(slot.priceCents != null ? { marketPriceCents: slot.priceCents } : {}),
    });
  }
  const totals: ScopeTotals = part ? totalsOf(statuses) : summary;
  return {
    name: part ? `${setName}: ${part}` : `${setName}: ${scopeLabel(summary.scope).toLowerCase()}`,
    game,
    themeDescription: part ? partHandoffNote(summary, part, totals) : scopeHandoffNote(summary),
    ...(totals.missingCostCents > 0 ? { budgetCents: totals.missingCostCents } : {}),
    slots,
  };
}

/**
 * The wishlist page with these exact prints proposed as targets: one `print`
 * parameter per slot (`cardId|variantKey`, the variant left out for a One
 * Piece print, whose catalog id is already one printing), plus the scope and
 * set they came from.
 */
export function wishlistTargetsPath(input: {
  setId: string;
  game: 'pokemon' | 'onepiece';
  scopeText: string;
  statuses: SlotStatus[];
  viewBySlot: ReadonlyMap<string, SetSlotView>;
}): string {
  const params = new URLSearchParams();
  params.set('from', 'sets');
  params.set('set', input.setId);
  params.set('game', input.game);
  params.set('scope', input.scopeText);
  for (const status of input.statuses) {
    const view = input.viewBySlot.get(status.slot.slotId);
    const variant = view?.variantKey ?? null;
    params.append('print', variant ? `${status.slot.cardId}|${variant}` : status.slot.cardId);
  }
  return `/wishlist?${params.toString()}`;
}
