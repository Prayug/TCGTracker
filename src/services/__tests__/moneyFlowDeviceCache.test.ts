import { beforeEach, describe, expect, it } from 'vitest';
import {
  SAVED_MEMBER_LIMIT,
  SAVED_PERCENT_LEADERS,
  deviceMoneyFlowCache,
  type MoneyFlowMember,
  type MoneyFlowPayload,
} from '../moneyFlowApi';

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

  it('keeps the largest moves of a long read and its true total, so the page knows it is partial', () => {
    const member = (i: number): MoneyFlowMember => ({
      key: `raw:p${String(i).padStart(4, '0')}`,
      cardId: `swsh7-${i}`,
      name: `Print ${i}`,
      setId: 'swsh7',
      setName: 'Evolving Skies',
      finish: 'raw',
      variant: 'Holofoil',
      era: 'modern',
      specials: [],
      previousCents: 10_000,
      // Alternating rises and falls; the size grows with i, with one tie at the cut.
      currentCents: 10_000 + (i % 2 ? i : -i),
      moveCents: i % 2 ? i : -i,
      changePercent: i / 100,
    });
    const members = Array.from({ length: SAVED_MEMBER_LIMIT + 300 }, (_, i) => member(i + 1));
    // Served out of order: the saved copy must not depend on it.
    const shuffled = [...members].reverse();
    shuffled.push({ ...member(800), key: 'raw:a-tie' });
    deviceMoneyFlowCache.write('pokemon:30', {
      data: { ...payload('https://images.example/a.png'), members: shuffled, membersTotal: 801 },
      market: null,
      savedAt: '2026-12-18T17:00:00Z',
    });
    const saved = deviceMoneyFlowCache.read('pokemon:30')!.data;
    expect(saved.members).toHaveLength(SAVED_MEMBER_LIMIT);
    expect(saved.membersTotal).toBe(801);
    const sizes = saved.members!.map((m) => Math.abs(m.moveCents));
    expect(sizes[0]).toBe(800);
    expect(Math.min(...sizes)).toBe(800 - SAVED_MEMBER_LIMIT + 2);
    // Equal moves list in key order, whatever order they arrived in.
    expect(saved.members!.slice(0, 2).map((m) => m.key)).toEqual(['raw:a-tie', 'raw:p0800']);
  });

  it('keeps the largest percent moves of a long read even when their dollars are small', () => {
    const member = (key: string, previousCents: number, currentCents: number): MoneyFlowMember => ({
      key,
      cardId: key,
      name: key,
      setId: 'swsh7',
      setName: 'Evolving Skies',
      finish: 'raw',
      variant: 'Holofoil',
      era: 'modern',
      specials: [],
      previousCents,
      currentCents,
      moveCents: currentCents - previousCents,
      changePercent: Math.round(((currentCents - previousCents) / previousCents) * 10000) / 100,
    });
    // Enough $20 moves on $200 cards to fill the cap, then cheap cards that doubled or halved.
    const members = [
      ...Array.from({ length: SAVED_MEMBER_LIMIT + 10 }, (_, i) =>
        member(`raw:m${String(i).padStart(4, '0')}`, 20_000, i % 2 ? 22_000 : 18_000)
      ),
      ...Array.from({ length: SAVED_PERCENT_LEADERS + 5 }, (_, i) =>
        member(`raw:cheap-up-${String(i).padStart(3, '0')}`, 800, 1_600 + i)
      ),
      member('raw:cheap-down', 1_000, 400),
    ];
    deviceMoneyFlowCache.write('pokemon:7', {
      data: { ...payload('https://images.example/a.png'), members, membersTotal: members.length },
      market: null,
      savedAt: '2026-12-18T17:00:00Z',
    });
    const keys = new Set(deviceMoneyFlowCache.read('pokemon:7')!.data.members!.map((m) => m.key));
    const cheapUp = [...keys].filter((k) => k.startsWith('raw:cheap-up-'));
    expect(cheapUp).toHaveLength(SAVED_PERCENT_LEADERS);
    // The five smallest of the cheap doubles are the ones left out.
    expect(keys.has('raw:cheap-up-000')).toBe(false);
    expect(keys.has(`raw:cheap-up-${String(SAVED_PERCENT_LEADERS + 4).padStart(3, '0')}`)).toBe(
      true
    );
    expect(keys.has('raw:cheap-down')).toBe(true);
  });
});
