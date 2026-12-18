import { beforeEach, describe, expect, it } from 'vitest';
import { deviceMoneyFlowCache, type MoneyFlowPayload } from '../moneyFlowApi';

const exemplar = (imageSmall: string | null) => ({
  productName: 'Umbreon VMAX',
  changePercent: 37.2,
  currentPrice: 1482,
  previousPrice: 1080.35,
  imageSmall,
  imageLarge: imageSmall,
  cardId: 'swsh7-215',
  setId: 'swsh7',
  setName: 'Evolving Skies',
  rarity: null,
  finish: 'raw' as const,
});

const row = (imageSmall: string | null) => ({
  id: 'swsh7-215-raw-0',
  productName: 'Umbreon VMAX',
  changePercent: 37.2,
  currentPrice: 1482,
  previousPrice: 1080.35,
  absDollarMove: 401.65,
  imageSmall,
  imageLarge: imageSmall,
  cardId: 'swsh7-215',
  setName: 'Evolving Skies',
  finish: 'raw' as const,
  era: 'modern' as const,
  segmentLabel: 'Modern · Raw',
  specials: [],
});

function payload(image: string): MoneyFlowPayload {
  const cohort = { id: 'era_finish:modern|raw', exemplars: [exemplar(image)] };
  return {
    days: 30,
    date: '2026-12-18',
    eras: [cohort],
    finishes: [],
    eraFinishes: [cohort],
    specials: [],
    rotationInto: [],
    rotationOut: [],
    mostActive: [],
    topGainers: [row(image)],
    topLosers: [],
  } as unknown as MoneyFlowPayload;
}

describe('device copy of the overview', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips the last overview with its date and keeps image links', () => {
    const data = payload('https://images.example/swsh7/215.png');
    deviceMoneyFlowCache.write('pokemon:30', {
      data,
      market: null,
      savedAt: '2026-12-18T17:00:00Z',
    });
    const saved = deviceMoneyFlowCache.read('pokemon:30');
    expect(saved?.savedAt).toBe('2026-12-18T17:00:00Z');
    expect(saved?.data.topGainers[0].imageSmall).toBe('https://images.example/swsh7/215.png');
    expect(deviceMoneyFlowCache.read('pokemon:7')).toBeNull();
  });

  it('drops inline images so the saved copy stays small', () => {
    const inline = `data:image/svg+xml,${'x'.repeat(2000)}`;
    deviceMoneyFlowCache.write('pokemon:30', {
      data: payload(inline),
      market: null,
      savedAt: '2026-12-18T17:00:00Z',
    });
    const saved = deviceMoneyFlowCache.read('pokemon:30');
    expect(saved?.data.topGainers[0].imageSmall).toBeNull();
    expect(saved?.data.eraFinishes[0].exemplars[0].imageLarge).toBeNull();
    expect(localStorage.getItem('tcg_money_flow_v1:pokemon:30')!.length).toBeLessThan(2000);
  });

  it('reads a damaged copy as nothing saved', () => {
    localStorage.setItem('tcg_money_flow_v1:pokemon:30', '{not json');
    expect(deviceMoneyFlowCache.read('pokemon:30')).toBeNull();
    localStorage.setItem('tcg_money_flow_v1:pokemon:30', JSON.stringify({ savedAt: 3 }));
    expect(deviceMoneyFlowCache.read('pokemon:30')).toBeNull();
  });
});
