/**
 * Invented collectors and holdings for isolated instances and the end-to-end
 * suite. Nobody here is a real person and the addresses use the reserved
 * `.test` top-level domain, so nothing can be delivered to them.
 *
 * Collector A holds the shapes the vault has to keep apart: two purchases of
 * the same print at different prices, a reverse-holo copy, a graded slab, a
 * gift with a confirmed zero cost, a copy whose cost was never recorded and a
 * One Piece card. Collector B holds one unrelated card so a test can prove
 * that neither account sees the other's vault.
 *
 * What was paid is fixture input. Market prices are never written here: they
 * come from the database the instance runs on.
 */
import type { VaultLotInput, VaultMutation } from '@tcgtracker/shared';

export interface FixtureActor {
  key: 'collectorA' | 'collectorB';
  username: string;
  email: string;
  /** Local test password. Valid only on a disposable isolated instance. */
  password: string;
  deviceId: string;
  lots: VaultLotInput[];
}

const FIXTURE_PASSWORD = 'Fixture-Only-Passw0rd!';

const pokemonCard = (id: string, name: string, number: string): Record<string, unknown> => ({
  id,
  name,
  number,
  set: { id: 'swsh7', name: 'Evolving Skies' },
});

export const FIXTURE_ACTORS: FixtureActor[] = [
  {
    key: 'collectorA',
    username: 'collector_a',
    email: 'collector.a@fixtures.test',
    password: FIXTURE_PASSWORD,
    deviceId: 'fixture-device-a',
    lots: [
      {
        lotId: 'fixture-a-umbreon-show',
        game: 'pokemon',
        cardId: 'swsh7-215',
        cardName: 'Umbreon VMAX',
        variant: 'holofoil',
        condition: 'near-mint',
        quantity: 1,
        cost: { state: 'known', unitCents: 185_000 },
        acquisition: 'purchase',
        acquiredAt: '2025-03-14',
        notes: 'Card show, table 14',
        card: pokemonCard('swsh7-215', 'Umbreon VMAX', '215'),
      },
      {
        lotId: 'fixture-a-umbreon-online',
        game: 'pokemon',
        cardId: 'swsh7-215',
        cardName: 'Umbreon VMAX',
        variant: 'holofoil',
        condition: 'near-mint',
        quantity: 2,
        cost: { state: 'known', unitCents: 201_050 },
        acquisition: 'purchase',
        acquiredAt: '2026-08-02',
        notes: 'Online, two copies in one order',
        card: pokemonCard('swsh7-215', 'Umbreon VMAX', '215'),
      },
      {
        lotId: 'fixture-a-pinsir-reverse',
        game: 'pokemon',
        cardId: 'swsh7-1',
        cardName: 'Pinsir',
        variant: 'reverseHolofoil',
        condition: 'lightly-played',
        quantity: 3,
        cost: { state: 'known', unitCents: 45 },
        acquisition: 'pull',
        acquiredAt: '2021-09-01',
        card: pokemonCard('swsh7-1', 'Pinsir', '1'),
      },
      {
        lotId: 'fixture-a-umbreon-slab',
        game: 'pokemon',
        cardId: 'swsh7-215',
        cardName: 'Umbreon VMAX',
        variant: 'holofoil',
        condition: 'near-mint',
        quantity: 1,
        cost: { state: 'known', unitCents: 412_500 },
        acquisition: 'purchase',
        acquiredAt: '2026-01-20',
        grade: { company: 'PSA', grade: '10', certNumber: 'FIXTURE-0001' },
        card: pokemonCard('swsh7-215', 'Umbreon VMAX', '215'),
      },
      {
        lotId: 'fixture-a-hoppip-gift',
        game: 'pokemon',
        cardId: 'swsh7-2',
        cardName: 'Hoppip',
        variant: 'normal',
        condition: 'near-mint',
        quantity: 1,
        cost: { state: 'known', unitCents: 0 },
        acquisition: 'gift',
        acquiredAt: '2024-12-25',
        card: pokemonCard('swsh7-2', 'Hoppip', '2'),
      },
      {
        lotId: 'fixture-a-skiploom-unknown',
        game: 'pokemon',
        cardId: 'swsh7-3',
        cardName: 'Skiploom',
        variant: 'normal',
        condition: 'raw',
        quantity: 1,
        cost: { state: 'unknown' },
        card: pokemonCard('swsh7-3', 'Skiploom', '3'),
      },
      {
        lotId: 'fixture-a-luffy',
        game: 'onepiece',
        cardId: 'OP-05::OP05-119::Monkey.D.Luffy (119)',
        cardName: 'Monkey.D.Luffy (119)',
        condition: 'near-mint',
        quantity: 1,
        cost: { state: 'known', unitCents: 2_400 },
        acquisition: 'trade',
        acquiredAt: '2026-05-09',
        card: {
          id: 'OP-05::OP05-119::Monkey.D.Luffy (119)',
          name: 'Monkey.D.Luffy (119)',
          number: 'OP05-119',
          set: { id: 'OP-05', name: 'Awakening of the New Era' },
        },
      },
    ],
  },
  {
    key: 'collectorB',
    username: 'collector_b',
    email: 'collector.b@fixtures.test',
    password: FIXTURE_PASSWORD,
    deviceId: 'fixture-device-b',
    lots: [
      {
        lotId: 'fixture-b-charizard',
        game: 'pokemon',
        cardId: 'base1-4',
        cardName: 'Charizard',
        variant: 'holofoil',
        condition: 'moderately-played',
        quantity: 1,
        cost: { state: 'known', unitCents: 31_000 },
        acquisition: 'purchase',
        acquiredAt: '2019-06-30',
        card: {
          id: 'base1-4',
          name: 'Charizard',
          number: '4',
          set: { id: 'base1', name: 'Base' },
        },
      },
    ],
  },
];

/**
 * The single mutation that records an actor's holdings. Its id is fixed, so
 * seeding twice replays the stored outcome instead of adding the lots again.
 */
export function fixtureSeedMutation(actor: FixtureActor): VaultMutation {
  return {
    mutationId: `fixture-seed-${actor.key}`,
    deviceId: actor.deviceId,
    seq: 1,
    baseVersion: 0,
    kind: 'import',
    label: 'Fixture holdings',
    ops: actor.lots.map((lot) => ({ type: 'lot.create' as const, lot })),
  };
}
