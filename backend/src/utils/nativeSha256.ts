import { createHash } from 'crypto';
import { pricing } from '@tcgtracker/shared';

/** A UTF-16 surrogate with no partner: not valid text, and the two encoders treat it differently. */
const LONE_SURROGATE = /\p{Surrogate}/u;

/**
 * `pricing.sha256Hex` through Node's crypto. A quote's trace reference hashes
 * every observation of the card, tens of kilobytes each, which the portable
 * JavaScript version takes milliseconds over. Same digest for every string.
 */
export const nativeSha256Hex: pricing.Sha256Hex = (text) =>
  LONE_SURROGATE.test(text)
    ? pricing.sha256Hex(text)
    : createHash('sha256').update(text, 'utf8').digest('hex');
