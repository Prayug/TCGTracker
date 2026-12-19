import { asBoolean, asRecord, createLocalStore, useLocalStore } from './localStore';

/**
 * Screenshot privacy. Two independent switches:
 *
 * - `hideMoney` hides what is personal about money: what I paid, what my
 *   holdings are worth, what I made or lost, my budgets and targets. Public
 *   market prices stay visible, and so does the art.
 * - `hideDetails` hides what could identify me or a copy: account name and
 *   email, notes, where a card is stored, acquisition dates, certificate
 *   numbers and seller names.
 *
 * Hiding is presentational. It never changes stored data, totals or exports.
 */
export interface PrivacySettings {
  hideMoney: boolean;
  hideDetails: boolean;
}

export const PRIVACY_DEFAULTS: PrivacySettings = { hideMoney: false, hideDetails: false };

export const privacyStore = createLocalStore<PrivacySettings>({
  key: 'tcg.privacy',
  version: 1,
  defaults: PRIVACY_DEFAULTS,
  parse(raw) {
    const r = asRecord(raw);
    return {
      hideMoney: asBoolean(r.hideMoney, false),
      hideDetails: asBoolean(r.hideDetails, false),
    };
  },
});

export function usePrivacy(): PrivacySettings {
  return useLocalStore(privacyStore);
}

export function setPrivacy(patch: Partial<PrivacySettings>): void {
  privacyStore.set((current) => ({ ...current, ...patch }));
}

/** What a hidden amount renders as. Fixed width so a row does not reveal magnitude. */
export const MONEY_MASK = '•••••';
/** What a hidden detail renders as. */
export const DETAIL_MASK = 'Hidden';

/**
 * For string contexts (chart ticks, titles, aria labels, CSV previews):
 * returns a function that passes a personal amount through, or masks it.
 */
export function useMoneyMask(): (text: string) => string {
  const { hideMoney } = usePrivacy();
  return hideMoney ? () => MONEY_MASK : (text) => text;
}

/** Same as `useMoneyMask`, for identifying details. */
export function useDetailMask(): (text: string) => string {
  const { hideDetails } = usePrivacy();
  return hideDetails ? () => DETAIL_MASK : (text) => text;
}
