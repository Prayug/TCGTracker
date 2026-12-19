import type { Database } from 'sqlite3';
import { allDbRows, runDb } from '../../utils/dbAsync';
import type { PackGame } from './packConfig';

/**
 * The simulated collection: cards pulled from simulated packs. It only ever
 * reads and writes `simulated_pulls`. Nothing here touches user_collections or
 * portfolio_lots, so a simulated pull cannot change what someone owns, what
 * their vault is worth or their profit and loss.
 */

export type Simulator = 'bracket' | 'set';
export const SIMULATORS: readonly Simulator[] = ['bracket', 'set'];
export const MAX_PULLS_PER_SAVE = 500;

export interface SimulatedPullInput {
  game: PackGame;
  simulator: Simulator;
  drawId: string;
  packId: string;
  packName: string;
  cardId: string;
  cardName: string;
  setName: string | null;
  cardNumber: string | null;
  rarity: string | null;
  imageUrl: string | null;
  pullKind: 'raw' | 'slab';
  grader: string | null;
  grade: string | null;
  /** Null when the card had no price at the time: unknown, never 0. */
  valueCents: number | null;
  packPriceCents: number | null;
  poolVersion: string | null;
  openedAt: string;
}

export interface SimulatedPull extends SimulatedPullInput {
  id: number;
}

interface PullRow {
  id: number;
  game: string;
  simulator: string;
  draw_id: string;
  pack_id: string;
  pack_name: string;
  card_id: string;
  card_name: string;
  set_name: string | null;
  card_number: string | null;
  rarity: string | null;
  image_url: string | null;
  pull_kind: string;
  grader: string | null;
  grade: string | null;
  value_cents: number | null;
  pack_price_cents: number | null;
  pool_version: string | null;
  opened_at: string;
}

function fromRow(row: PullRow): SimulatedPull {
  return {
    id: row.id,
    game: row.game === 'onepiece' ? 'onepiece' : 'pokemon',
    simulator: row.simulator === 'set' ? 'set' : 'bracket',
    drawId: row.draw_id,
    packId: row.pack_id,
    packName: row.pack_name,
    cardId: row.card_id,
    cardName: row.card_name,
    setName: row.set_name,
    cardNumber: row.card_number,
    rarity: row.rarity,
    imageUrl: row.image_url,
    pullKind: row.pull_kind === 'slab' ? 'slab' : 'raw',
    grader: row.grader,
    grade: row.grade,
    valueCents: row.value_cents,
    packPriceCents: row.pack_price_cents,
    poolVersion: row.pool_version,
    openedAt: row.opened_at,
  };
}

export class SimulatedPullStore {
  constructor(private readonly db: () => Database) {}

  list(userId: number, game: PackGame): Promise<SimulatedPull[]> {
    return allDbRows<PullRow>(
      this.db(),
      `SELECT * FROM simulated_pulls WHERE user_id = ? AND game = ?
        ORDER BY opened_at DESC, id DESC`,
      [userId, game]
    ).then((rows) => rows.map(fromRow));
  }

  /** Saving the same draw twice keeps one row, so a retried save cannot duplicate. */
  async save(userId: number, pulls: SimulatedPullInput[]): Promise<{ saved: number }> {
    let saved = 0;
    for (const pull of pulls) {
      const result = await runDb(
        this.db(),
        `INSERT OR IGNORE INTO simulated_pulls
           (user_id, game, simulator, draw_id, pack_id, pack_name, card_id, card_name, set_name,
            card_number, rarity, image_url, pull_kind, grader, grade, value_cents,
            pack_price_cents, pool_version, opened_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          pull.game,
          pull.simulator,
          pull.drawId,
          pull.packId,
          pull.packName,
          pull.cardId,
          pull.cardName,
          pull.setName,
          pull.cardNumber,
          pull.rarity,
          pull.imageUrl,
          pull.pullKind,
          pull.grader,
          pull.grade,
          pull.valueCents,
          pull.packPriceCents,
          pull.poolVersion,
          pull.openedAt,
        ]
      );
      saved += result.changes;
    }
    return { saved };
  }

  async remove(userId: number, id: number): Promise<boolean> {
    const result = await runDb(
      this.db(),
      'DELETE FROM simulated_pulls WHERE id = ? AND user_id = ?',
      [id, userId]
    );
    return result.changes > 0;
  }

  async clear(userId: number, game: PackGame): Promise<number> {
    const result = await runDb(
      this.db(),
      'DELETE FROM simulated_pulls WHERE user_id = ? AND game = ?',
      [userId, game]
    );
    return result.changes;
  }
}
