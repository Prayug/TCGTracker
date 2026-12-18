/**
 * Card Show Mode: the maths of a session at a table.
 *
 *   import { show } from '@tcgtracker/shared';
 *
 *   show.analyzeStack(items); // drivers, concentration, unpriced share
 *   show.maxOfferForStack(items, settings, budgetLeftCents);
 *   show.allocateBundle(9_000, lines); // exact cents per lot
 *
 * See api.ts for the endpoints under /api/show.
 */
export * from './types';
export * from './allocation';
export * from './stack';
export * from './trade';
export * from './summary';
export * from './sellerOffer';
export * from './api';
