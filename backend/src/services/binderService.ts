import { randomBytes } from 'crypto';
import { Database } from 'sqlite3';
import { allDbRows, getDbRow, runDb } from '../utils/dbAsync';

export interface BinderRow {
  id: number;
  user_id: number;
  name: string;
  game: string;
  pages: number;
  slots_per_page: number;
  theme_description: string | null;
  budget_cents: number | null;
  constraints_json: string | null;
  total_cost_cents: number | null;
  created_at: string;
  updated_at: string;
  /** Added by migration 240; absent on databases that have not run it. */
  layout?: string | null;
  version?: number;
  cover_json?: string | null;
  share_token?: string | null;
}

export interface BinderSlotRow {
  id: number;
  binder_id: number;
  page_number: number;
  slot_position: number;
  card_id: string;
  card_snapshot: string | null;
  market_price_cents: number | null;
  notes: string | null;
  created_at: string;
  kind?: string | null;
  vault_lot_id?: string | null;
  copy_index?: number | null;
  copy_key?: string | null;
  is_mirror?: number;
  locked?: number;
  vacated_at?: string | null;
  vacancy_reason?: string | null;
}

// ---------------------------------------------------------------------------
// Albums: page layouts, pocket types and placement maths.
// ---------------------------------------------------------------------------

export type AlbumLayout = '2x2' | '3x3' | '3x4';

/** `3x4` is the twelve-pocket page: three across, four down. */
export const ALBUM_LAYOUTS: Record<AlbumLayout, { rows: number; cols: number; perPage: number }> = {
  '2x2': { rows: 2, cols: 2, perPage: 4 },
  '3x3': { rows: 3, cols: 3, perPage: 9 },
  '3x4': { rows: 4, cols: 3, perPage: 12 },
};

export const MAX_ALBUM_PAGES = 200;

export function isAlbumLayout(value: unknown): value is AlbumLayout {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ALBUM_LAYOUTS, value);
}

/** Binders saved before layouts existed were nine-pocket pages. */
export function layoutOfRow(row: Pick<BinderRow, 'slots_per_page' | 'layout'>): AlbumLayout {
  if (isAlbumLayout(row.layout)) return row.layout;
  if (row.slots_per_page === 4) return '2x2';
  if (row.slots_per_page === 12) return '3x4';
  return '3x3';
}

/**
 * Position across the whole album. Old saved plans put every pocket on page 1
 * with positions past the page size, which this reads as later pages.
 */
export function pocketIndexOf(pageNumber: number, slotPosition: number, perPage: number): number {
  return (Math.max(1, pageNumber) - 1) * perPage + Math.max(0, slotPosition);
}

export function placeOf(index: number, perPage: number) {
  return { page_number: Math.floor(index / perPage) + 1, slot_position: index % perPage };
}

export type PocketKind = 'owned' | 'planned' | 'vacant';

export interface ReflowPocket {
  id: number;
  index: number;
  locked: boolean;
}

export interface ReflowConflict {
  id: number;
  index: number;
  /** 1-based page, row and column of the locked pocket in the current layout. */
  page: number;
  row: number;
  col: number;
}

export type ReflowResolution = 'keep-order' | 'unlock';

export interface ReflowPlan {
  from: AlbumLayout;
  layout: AlbumLayout;
  pages: number;
  placements: { id: number; index: number }[];
  /** Locked pockets whose spot does not exist on the new page. */
  conflicts: ReflowConflict[];
  /** Pockets whose reading-order position changes. */
  shifted: number;
}

/**
 * Re-cut an album to another page layout without losing a card.
 *
 * A locked pocket keeps its physical spot (page, row, column) when the new
 * page has that spot. When it does not (the right column of a 3x3 page on a
 * 2x2 page), that is a conflict: the caller must choose to keep its reading
 * order position (`keep-order`) or let it flow (`unlock`). Without a choice
 * the plan is still computed as `keep-order` so it can be previewed.
 * Everything else keeps its reading order and gaps, stepping forward only
 * where a locked pocket now sits.
 */
export function planReflow(
  pockets: ReflowPocket[],
  from: AlbumLayout,
  to: AlbumLayout,
  pages: number,
  resolution?: ReflowResolution
): ReflowPlan {
  const a = ALBUM_LAYOUTS[from];
  const b = ALBUM_LAYOUTS[to];
  const sorted = [...pockets].sort((x, y) => x.index - y.index || x.id - y.id);
  const claimed = new Set<number>();
  const target = new Map<number, number>();
  const conflicts: ReflowConflict[] = [];
  const flowing: ReflowPocket[] = [];
  const keepOrder: ReflowPocket[] = [];

  const claimFrom = (start: number) => {
    let t = start;
    while (claimed.has(t)) t++;
    claimed.add(t);
    return t;
  };

  for (const p of sorted) {
    if (!p.locked) {
      flowing.push(p);
      continue;
    }
    const page = Math.floor(p.index / a.perPage);
    const within = p.index % a.perPage;
    const row = Math.floor(within / a.cols);
    const col = within % a.cols;
    if (row < b.rows && col < b.cols) {
      const t = page * b.perPage + row * b.cols + col;
      claimed.add(t);
      target.set(p.id, t);
      continue;
    }
    conflicts.push({ id: p.id, index: p.index, page: page + 1, row: row + 1, col: col + 1 });
    if (resolution === 'unlock') flowing.push(p);
    else keepOrder.push(p);
  }
  for (const p of keepOrder) target.set(p.id, claimFrom(p.index));
  flowing.sort((x, y) => x.index - y.index || x.id - y.id);
  let cursor = 0;
  for (const p of flowing) {
    const t = claimFrom(Math.max(p.index, cursor));
    target.set(p.id, t);
    cursor = t + 1;
  }

  let maxIndex = -1;
  const placements = sorted.map((p) => {
    const index = target.get(p.id) ?? p.index;
    maxIndex = Math.max(maxIndex, index);
    return { id: p.id, index };
  });
  const capacityPages = Math.ceil((Math.max(1, pages) * a.perPage) / b.perPage);
  const neededPages = Math.ceil((maxIndex + 1) / b.perPage);
  return {
    from,
    layout: to,
    pages: Math.min(MAX_ALBUM_PAGES, Math.max(1, capacityPages, neededPages)),
    placements,
    conflicts,
    shifted: placements.filter((p, i) => p.index !== sorted[i].index).length,
  };
}

/**
 * Check a requested arrangement against the album: every pocket stays unique,
 * locked pockets stay put, nothing falls off the end. Returns a reason or null.
 */
export function arrangementProblem(
  current: ReflowPocket[],
  placements: { slotId: number; index: number }[],
  perPage: number
): string | null {
  const byId = new Map(current.map((p) => [p.id, p]));
  const next = new Map(current.map((p) => [p.id, p.index]));
  const seen = new Set<number>();
  for (const pl of placements) {
    const pocket = byId.get(pl.slotId);
    if (!pocket) return `Pocket ${pl.slotId} is not in this album.`;
    if (seen.has(pl.slotId)) return `Pocket ${pl.slotId} is placed twice.`;
    seen.add(pl.slotId);
    if (!Number.isInteger(pl.index) || pl.index < 0 || pl.index >= MAX_ALBUM_PAGES * perPage) {
      return `Position ${pl.index} is outside the album.`;
    }
    if (pocket.locked && pl.index !== pocket.index) {
      return 'A locked pocket cannot move. Unlock it first.';
    }
    next.set(pl.slotId, pl.index);
  }
  const used = new Set<number>();
  for (const index of next.values()) {
    if (used.has(index)) return 'Two cards cannot share a pocket.';
    used.add(index);
  }
  return null;
}

export class AlbumError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

export interface AlbumCover {
  kind: 'swatch' | 'art';
  id?: string;
  cardId?: string;
  image?: string | null;
  cardName?: string | null;
}

export interface AlbumPocket {
  id: number;
  binderId: number;
  pageNumber: number;
  slotPosition: number;
  index: number;
  page: number;
  row: number;
  col: number;
  kind: PocketKind;
  cardId: string;
  cardSnapshot: string | null;
  marketPriceCents: number | null;
  notes: string | null;
  createdAt: string;
  vaultLotId: string | null;
  copyIndex: number | null;
  mirror: boolean;
  locked: boolean;
  vacatedAt: string | null;
  vacancyReason: string | null;
}

export interface Album {
  id: number;
  userId: number;
  name: string;
  game: string;
  layout: AlbumLayout;
  rows: number;
  cols: number;
  slotsPerPage: number;
  pages: number;
  version: number;
  themeDescription: string | null;
  budgetCents: number | null;
  constraintsJson: string | null;
  totalCostCents: number | null;
  cover: AlbumCover | null;
  shared: boolean;
  createdAt: string;
  updatedAt: string;
  slots: AlbumPocket[];
  counts: { owned: number; planned: number; vacant: number; mirrors: number; empty: number };
}

export interface SharedAlbum {
  name: string;
  game: string;
  layout: AlbumLayout;
  rows: number;
  cols: number;
  pages: number;
  themeDescription: string | null;
  cover: AlbumCover | null;
  pockets: {
    index: number;
    kind: PocketKind;
    /** A virtual mirror of a copy that sits in another pocket: never counted as a holding. */
    mirror: boolean;
    cardId: string;
    cardName: string | null;
    cardNumber: string | null;
    setName: string | null;
    imageSmall: string | null;
    imageLarge: string | null;
  }[];
}

export interface NextPocket {
  binderId: number;
  binderName: string;
  game: string;
  layout: AlbumLayout;
  slotId: number;
  index: number;
  page: number;
  pocket: number;
  kind: 'planned' | 'vacant';
  cardId: string;
  cardName: string | null;
  imageSmall: string | null;
  plannedPriceCents: number | null;
  /** `owned_copy`: an unplaced copy you own fits it now (`lotId`). */
  reason: 'owned_copy' | 'planned';
  lotId: string | null;
  candidates: number;
}

function parseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as T;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

type SnapshotLike = Record<string, unknown>;

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}

/** The pocket snapshot shape (BinderCard) from a vault lot's stored card. */
export function snapshotFromLotCard(cardId: string, cardName: string, cardJson: string | null) {
  const card = parseJson<SnapshotLike>(cardJson) ?? {};
  const images = (card.images as SnapshotLike | undefined) ?? {};
  const set = (card.set as SnapshotLike | undefined) ?? {};
  return {
    cardId,
    cardName: str(card.name) ?? cardName,
    setId: str(set.id) ?? str(card.setId) ?? '',
    setName: str(set.name) ?? str(card.setName) ?? '',
    cardNumber: str(card.number) ?? str(card.cardNumber) ?? '',
    rarity: str(card.rarity) ?? '',
    types: '',
    imageSmall: str(images.small) ?? str(card.imageSmall) ?? str(card.image) ?? null,
    imageLarge: str(images.large) ?? str(card.imageLarge) ?? null,
    marketPrice: null,
    score: 0,
  };
}

export interface BinderWithSlots extends BinderRow {
  slots: BinderSlotRow[];
}

export interface CreateBinderInput {
  name?: string;
  game?: string;
  pages?: number;
  slots_per_page?: number;
  theme_description?: string;
  budget_cents?: number;
  constraints_json?: string;
  layout?: AlbumLayout;
}

export interface SlotInput {
  page_number: number;
  slot_position: number;
  card_id: string;
  card_snapshot?: string;
  market_price_cents?: number;
  notes?: string;
}

export class BinderService {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private db: Database,
    private clock: () => Date = () => new Date(),
    private newToken: () => string = () => randomBytes(18).toString('base64url')
  ) {}

  async createBinder(
    userId: number,
    input: CreateBinderInput,
    slots?: SlotInput[]
  ): Promise<BinderWithSlots> {
    const perPage = input.layout
      ? ALBUM_LAYOUTS[input.layout].perPage
      : (input.slots_per_page ?? 9);
    // A caller that only names a page size still gets the matching layout.
    const layout =
      input.layout ??
      (Object.keys(ALBUM_LAYOUTS) as AlbumLayout[]).find(
        (l) => ALBUM_LAYOUTS[l].perPage === perPage
      );
    const columns = ['user_id', 'name', 'game', 'pages', 'slots_per_page'];
    const values: unknown[] = [
      userId,
      input.name ?? 'My Binder',
      input.game ?? 'pokemon',
      input.pages ?? 1,
      perPage,
    ];
    if (layout) {
      columns.push('layout');
      values.push(layout);
    }
    columns.push('theme_description', 'budget_cents', 'constraints_json');
    values.push(
      input.theme_description ?? null,
      input.budget_cents ?? null,
      input.constraints_json ?? null
    );
    const { lastID } = await runDb(
      this.db,
      `INSERT INTO binders (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      values
    );

    if (slots && slots.length > 0) {
      for (const slot of slots) {
        await runDb(
          this.db,
          `INSERT INTO binder_slots (binder_id, page_number, slot_position, card_id, card_snapshot, market_price_cents, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            lastID,
            slot.page_number,
            slot.slot_position,
            slot.card_id,
            slot.card_snapshot ?? null,
            slot.market_price_cents ?? null,
            slot.notes ?? null,
          ]
        );
      }
    }

    return this.getBinderWithSlots(lastID, userId) as Promise<BinderWithSlots>;
  }

  async getBinder(binderId: number, userId: number): Promise<BinderRow | undefined> {
    return getDbRow<BinderRow>(this.db, 'SELECT * FROM binders WHERE id = ? AND user_id = ?', [
      binderId,
      userId,
    ]);
  }

  async getBinderWithSlots(binderId: number, userId: number): Promise<BinderWithSlots | undefined> {
    const binder = await this.getBinder(binderId, userId);
    if (!binder) return undefined;

    const slots = await allDbRows<BinderSlotRow>(
      this.db,
      'SELECT * FROM binder_slots WHERE binder_id = ? ORDER BY page_number, slot_position',
      [binderId]
    );

    return { ...binder, slots };
  }

  async listBinders(userId: number): Promise<BinderRow[]> {
    return allDbRows<BinderRow>(
      this.db,
      'SELECT * FROM binders WHERE user_id = ? ORDER BY updated_at DESC',
      [userId]
    );
  }

  async updateBinder(binderId: number, userId: number, updates: Partial<BinderRow>): Promise<void> {
    const fields: string[] = [];
    const values: unknown[] = [];

    const allowedFields = [
      'name',
      'game',
      'pages',
      'slots_per_page',
      'theme_description',
      'budget_cents',
      'constraints_json',
      'total_cost_cents',
    ];

    for (const [key, value] of Object.entries(updates)) {
      if (value !== undefined && allowedFields.includes(key)) {
        fields.push(`${key} = ?`);
        values.push(value);
      }
    }

    if (fields.length === 0) return;

    fields.push('updated_at = CURRENT_TIMESTAMP');
    values.push(binderId, userId);

    await runDb(
      this.db,
      `UPDATE binders SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`,
      values
    );
  }

  async deleteBinder(binderId: number, userId: number): Promise<void> {
    await runDb(this.db, 'DELETE FROM binders WHERE id = ? AND user_id = ?', [binderId, userId]);
  }

  async updateSlot(
    slotId: number,
    binderId: number,
    userId: number,
    updates: Partial<BinderSlotRow>
  ): Promise<void> {
    const binder = await this.getBinder(binderId, userId);
    if (!binder) throw new Error('Binder not found');

    const fields: string[] = [];
    const values: unknown[] = [];

    if (updates.card_id !== undefined) {
      fields.push('card_id = ?');
      values.push(updates.card_id);
    }
    if (updates.card_snapshot !== undefined) {
      fields.push('card_snapshot = ?');
      values.push(updates.card_snapshot);
    }
    if (updates.market_price_cents !== undefined) {
      fields.push('market_price_cents = ?');
      values.push(updates.market_price_cents);
    }
    if (updates.notes !== undefined) {
      fields.push('notes = ?');
      values.push(updates.notes);
    }

    if (fields.length === 0) return;

    values.push(slotId);
    await runDb(this.db, `UPDATE binder_slots SET ${fields.join(', ')} WHERE id = ?`, values);
  }

  async commitToVault(binderId: number, userId: number): Promise<number> {
    const binder = await this.getBinderWithSlots(binderId, userId);
    if (!binder) throw new Error('Binder not found');

    let added = 0;
    for (const slot of binder.slots) {
      if (!slot.card_id) continue;
      // Owned copies are already holdings and vacancies are sold copies:
      // adding either again would inflate the vault.
      if ((slot.kind ?? 'planned') !== 'planned') continue;
      const snapshot = slot.card_snapshot ? JSON.parse(slot.card_snapshot) : {};
      const cardName = snapshot.cardName || snapshot.name || slot.card_id;

      await runDb(
        this.db,
        `INSERT INTO user_collections
           (user_id, card_id, card_name, quantity, purchase_price, condition, notes, card_data)
         VALUES (?, ?, ?, 1, ?, 'NM', ?, ?)
         ON CONFLICT(user_id, card_id, condition) DO UPDATE SET
           quantity = quantity + 1,
           updated_at = CURRENT_TIMESTAMP`,
        [
          userId,
          slot.card_id,
          cardName,
          slot.market_price_cents ? slot.market_price_cents / 100 : null,
          `Added from binder: ${binder.name}`,
          slot.card_snapshot ?? null,
        ]
      );
      added++;
    }

    return added;
  }

  async commitToWishlist(binderId: number, userId: number): Promise<BinderSlotRow[]> {
    const binder = await this.getBinderWithSlots(binderId, userId);
    if (!binder) throw new Error('Binder not found');
    return binder.slots.filter((s) => s.card_id);
  }

  async getSlot(slotId: number): Promise<BinderSlotRow | undefined> {
    return getDbRow<BinderSlotRow>(this.db, 'SELECT * FROM binder_slots WHERE id = ?', [slotId]);
  }

  // -------------------------------------------------------------------------
  // Albums
  // -------------------------------------------------------------------------

  /** Album writes run one at a time so a version claim and its rows stay together. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private nowIso(): string {
    return this.clock().toISOString();
  }

  toAlbum(binder: BinderWithSlots): Album {
    const layout = layoutOfRow(binder);
    const dims = ALBUM_LAYOUTS[layout];
    let maxIndex = -1;
    const counts = { owned: 0, planned: 0, vacant: 0, mirrors: 0, empty: 0 };
    const slots: AlbumPocket[] = binder.slots.map((s) => {
      const index = pocketIndexOf(s.page_number, s.slot_position, dims.perPage);
      maxIndex = Math.max(maxIndex, index);
      const within = index % dims.perPage;
      const kind: PocketKind =
        s.kind === 'owned' || s.kind === 'vacant' ? (s.kind as PocketKind) : 'planned';
      const mirror = Boolean(s.is_mirror);
      if (kind === 'owned' && mirror) counts.mirrors++;
      else counts[kind]++;
      return {
        id: s.id,
        binderId: s.binder_id,
        pageNumber: s.page_number,
        slotPosition: s.slot_position,
        index,
        page: Math.floor(index / dims.perPage) + 1,
        row: Math.floor(within / dims.cols) + 1,
        col: (within % dims.cols) + 1,
        kind,
        cardId: s.card_id,
        cardSnapshot: s.card_snapshot,
        marketPriceCents: s.market_price_cents,
        notes: s.notes,
        createdAt: s.created_at,
        vaultLotId: s.vault_lot_id ?? null,
        copyIndex: s.copy_index ?? null,
        mirror,
        locked: Boolean(s.locked),
        vacatedAt: s.vacated_at ?? null,
        vacancyReason: s.vacancy_reason ?? null,
      };
    });
    slots.sort((x, y) => x.index - y.index);
    const pages = Math.min(
      MAX_ALBUM_PAGES,
      Math.max(1, binder.pages || 1, Math.ceil((maxIndex + 1) / dims.perPage))
    );
    counts.empty = Math.max(0, pages * dims.perPage - slots.length);
    return {
      id: binder.id,
      userId: binder.user_id,
      name: binder.name,
      game: binder.game,
      layout,
      rows: dims.rows,
      cols: dims.cols,
      slotsPerPage: dims.perPage,
      pages,
      version: binder.version ?? 1,
      themeDescription: binder.theme_description,
      budgetCents: binder.budget_cents,
      constraintsJson: binder.constraints_json,
      totalCostCents: binder.total_cost_cents,
      cover: parseJson<AlbumCover>(binder.cover_json),
      shared: Boolean(binder.share_token),
      createdAt: binder.created_at,
      updatedAt: binder.updated_at,
      slots,
      counts,
    };
  }

  async getAlbum(binderId: number, userId: number): Promise<Album | undefined> {
    await this.reconcileVacancies(userId, binderId);
    const binder = await this.getBinderWithSlots(binderId, userId);
    return binder ? this.toAlbum(binder) : undefined;
  }

  async listAlbums(userId: number): Promise<Album[]> {
    await this.reconcileVacancies(userId);
    const rows = await this.listBinders(userId);
    const albums: Album[] = [];
    for (const row of rows) {
      const binder = await this.getBinderWithSlots(row.id, userId);
      if (binder) albums.push(this.toAlbum(binder));
    }
    return albums;
  }

  async createAlbum(
    userId: number,
    input: {
      name: string;
      game: 'pokemon' | 'onepiece';
      layout: AlbumLayout;
      pages: number;
      themeDescription?: string;
    }
  ): Promise<Album> {
    const created = await this.createBinder(userId, {
      name: input.name,
      game: input.game,
      layout: input.layout,
      pages: Math.min(MAX_ALBUM_PAGES, Math.max(1, input.pages)),
      theme_description: input.themeDescription,
    });
    return this.toAlbum(created);
  }

  private async mustAlbum(binderId: number, userId: number): Promise<Album> {
    const binder = await this.getBinderWithSlots(binderId, userId);
    if (!binder) throw new AlbumError(404, 'not_found', 'Binder not found');
    return this.toAlbum(binder);
  }

  /**
   * A tab that sends an old version hears about the newer album before any
   * other check, so it can switch to it instead of being refused for a lock or
   * a pocket it has not seen yet.
   */
  private assertFresh(album: Album, expected: number | undefined): void {
    if (expected !== undefined && album.version !== expected) {
      throw new AlbumError(
        409,
        'stale_version',
        'This album changed somewhere else since you opened it.',
        { binder: album }
      );
    }
  }

  /**
   * Claim the next version. With `expected` the write only goes through when
   * nobody else has changed the album since that version (another tab, another
   * device); otherwise the caller gets the album as it now is.
   */
  private async claim(album: Album, userId: number, expected: number | undefined): Promise<void> {
    const params: unknown[] = [album.id, userId];
    let sql = `UPDATE binders SET version = COALESCE(version, 1) + 1, updated_at = CURRENT_TIMESTAMP
               WHERE id = ? AND user_id = ?`;
    if (expected !== undefined) {
      sql += ' AND COALESCE(version, 1) = ?';
      params.push(expected);
    }
    const { changes } = await runDb(this.db, sql, params);
    if (changes === 0) {
      const latest = await this.mustAlbum(album.id, userId);
      throw new AlbumError(
        409,
        'stale_version',
        'This album changed somewhere else since you opened it.',
        { binder: latest }
      );
    }
  }

  /** Move pockets without tripping UNIQUE(binder, page, position) mid-way. */
  private async writePositions(
    placements: { id: number; index: number }[],
    perPage: number
  ): Promise<void> {
    for (const p of placements) {
      await runDb(
        this.db,
        'UPDATE binder_slots SET page_number = ?, slot_position = -1 WHERE id = ?',
        [-p.id, p.id]
      );
    }
    for (const p of placements) {
      const place = placeOf(p.index, perPage);
      await runDb(
        this.db,
        'UPDATE binder_slots SET page_number = ?, slot_position = ? WHERE id = ?',
        [place.page_number, place.slot_position, p.id]
      );
    }
  }

  /** Pages only grow here, so a pocket placed past the last page brings its page with it. */
  private async growPages(album: Album, maxIndex: number): Promise<void> {
    const needed = Math.ceil((maxIndex + 1) / album.slotsPerPage);
    await runDb(this.db, 'UPDATE binders SET pages = MAX(COALESCE(pages, 1), ?) WHERE id = ?', [
      Math.min(MAX_ALBUM_PAGES, Math.max(album.pages, needed)),
      album.id,
    ]);
  }

  /** Put pockets at new positions (move, swap, insert and undo all arrive as this). */
  arrange(
    binderId: number,
    userId: number,
    expectedVersion: number,
    placements: { slotId: number; index: number }[]
  ): Promise<Album> {
    return this.exclusive(async () => {
      const album = await this.mustAlbum(binderId, userId);
      this.assertFresh(album, expectedVersion);
      const problem = arrangementProblem(
        album.slots.map((s) => ({ id: s.id, index: s.index, locked: s.locked })),
        placements,
        album.slotsPerPage
      );
      if (problem) throw new AlbumError(422, 'invalid_arrangement', problem);
      await this.claim(album, userId, expectedVersion);
      const moving = placements
        .filter((pl) => album.slots.find((s) => s.id === pl.slotId)?.index !== pl.index)
        .map((pl) => ({ id: pl.slotId, index: pl.index }));
      await this.writePositions(moving, album.slotsPerPage);
      const maxIndex = Math.max(
        -1,
        ...album.slots.map((s) => placements.find((p) => p.slotId === s.id)?.index ?? s.index)
      );
      await this.growPages(album, maxIndex);
      return this.mustAlbum(binderId, userId);
    });
  }

  setLocked(
    binderId: number,
    userId: number,
    expectedVersion: number,
    slotIds: number[],
    locked: boolean
  ): Promise<Album> {
    return this.exclusive(async () => {
      const album = await this.mustAlbum(binderId, userId);
      this.assertFresh(album, expectedVersion);
      const ids = slotIds.filter((id) => album.slots.some((s) => s.id === id));
      if (ids.length !== slotIds.length) {
        throw new AlbumError(422, 'invalid_pockets', 'Some pockets are not in this album.');
      }
      await this.claim(album, userId, expectedVersion);
      for (const id of ids) {
        await runDb(this.db, 'UPDATE binder_slots SET locked = ? WHERE id = ?', [
          locked ? 1 : 0,
          id,
        ]);
      }
      return this.mustAlbum(binderId, userId);
    });
  }

  /** Empty pockets. An owned copy goes back to being an unplaced copy in the vault. */
  clearPockets(
    binderId: number,
    userId: number,
    expectedVersion: number,
    slotIds: number[]
  ): Promise<Album> {
    return this.exclusive(async () => {
      const album = await this.mustAlbum(binderId, userId);
      this.assertFresh(album, expectedVersion);
      const pockets = slotIds.map((id) => album.slots.find((s) => s.id === id));
      if (pockets.some((p) => !p)) {
        throw new AlbumError(422, 'invalid_pockets', 'Some pockets are not in this album.');
      }
      if (pockets.some((p) => p?.locked)) {
        throw new AlbumError(409, 'pocket_locked', 'A locked pocket cannot be emptied.');
      }
      await this.claim(album, userId, expectedVersion);
      for (const id of slotIds) {
        await runDb(this.db, 'DELETE FROM binder_slots WHERE id = ? AND binder_id = ?', [
          id,
          binderId,
        ]);
      }
      return this.mustAlbum(binderId, userId);
    });
  }

  /** Put a planned print in an empty pocket, or swap the print a planned pocket waits for. */
  planPocket(
    binderId: number,
    userId: number,
    expectedVersion: number,
    input: { index: number; cardId: string; cardSnapshot?: string; marketPriceCents?: number }
  ): Promise<Album> {
    return this.exclusive(async () => {
      const album = await this.mustAlbum(binderId, userId);
      this.assertFresh(album, expectedVersion);
      this.checkIndex(album, input.index);
      const existing = album.slots.find((s) => s.index === input.index);
      if (existing?.locked) {
        throw new AlbumError(409, 'pocket_locked', 'That pocket is locked.');
      }
      if (existing?.kind === 'owned') {
        throw new AlbumError(
          409,
          'pocket_has_copy',
          'That pocket holds a copy you own. Empty it first.'
        );
      }
      await this.claim(album, userId, expectedVersion);
      const price =
        input.marketPriceCents != null && input.marketPriceCents > 0
          ? Math.round(input.marketPriceCents)
          : null;
      if (existing) {
        await runDb(
          this.db,
          `UPDATE binder_slots SET kind = 'planned', card_id = ?, card_snapshot = ?, market_price_cents = ?,
             vault_lot_id = NULL, copy_index = NULL, copy_key = NULL, is_mirror = 0,
             vacated_at = NULL, vacancy_reason = NULL
           WHERE id = ?`,
          [input.cardId, input.cardSnapshot ?? null, price, existing.id]
        );
      } else {
        const place = placeOf(input.index, album.slotsPerPage);
        await runDb(
          this.db,
          `INSERT INTO binder_slots (binder_id, page_number, slot_position, card_id, card_snapshot, market_price_cents, kind)
           VALUES (?, ?, ?, ?, ?, ?, 'planned')`,
          [
            binderId,
            place.page_number,
            place.slot_position,
            input.cardId,
            input.cardSnapshot ?? null,
            price,
          ]
        );
      }
      await this.growPages(album, input.index);
      return this.mustAlbum(binderId, userId);
    });
  }

  private checkIndex(album: Album, index: number) {
    if (!Number.isInteger(index) || index < 0 || index >= MAX_ALBUM_PAGES * album.slotsPerPage) {
      throw new AlbumError(422, 'invalid_index', `Pocket ${index} is outside the album.`);
    }
  }

  /** Where each copy of a lot sits, across every album of the user. */
  private async placementsOfLot(userId: number, lotId: string) {
    return allDbRows<{
      slot_id: number;
      binder_id: number;
      binder_name: string;
      copy_index: number | null;
      page_number: number;
      slot_position: number;
      slots_per_page: number;
      layout: string | null;
    }>(
      this.db,
      `SELECT s.id AS slot_id, s.binder_id, b.name AS binder_name, s.copy_index, s.page_number,
              s.slot_position, b.slots_per_page, b.layout
         FROM binder_slots s JOIN binders b ON b.id = s.binder_id
        WHERE b.user_id = ? AND s.vault_lot_id = ? AND s.copy_key IS NOT NULL`,
      [userId, lotId]
    );
  }

  /**
   * Fill a pocket with one specific copy you own (a vault lot and one of its
   * copies). A copy sits in at most one physical pocket; `mirror: true` makes
   * an explicit virtual mirror instead, which never counts as a holding.
   * Card Show Mode and Home call this.
   */
  fillPocket(
    userId: number,
    binderId: number,
    input: { index: number; lotId: string; mirror?: boolean; expectedVersion?: number }
  ): Promise<Album> {
    return this.exclusive(async () => {
      const album = await this.mustAlbum(binderId, userId);
      this.assertFresh(album, input.expectedVersion);
      this.checkIndex(album, input.index);
      const lot = await getDbRow<{
        lot_id: string;
        card_id: string;
        card_name: string;
        game: string;
        quantity: number;
        deleted_at: string | null;
        card_json: string | null;
      }>(
        this.db,
        `SELECT lot_id, card_id, card_name, game, quantity, deleted_at, card_json
           FROM vault_lots WHERE user_id = ? AND lot_id = ?`,
        [userId, input.lotId]
      );
      if (!lot) throw new AlbumError(404, 'lot_not_found', 'That copy is not in your vault.');
      if (lot.deleted_at || lot.quantity <= 0) {
        throw new AlbumError(409, 'lot_not_held', 'You no longer hold that copy.');
      }
      if (lot.game !== album.game) {
        throw new AlbumError(422, 'wrong_game', 'That copy belongs to the other game.');
      }
      const existing = album.slots.find((s) => s.index === input.index);
      if (existing?.locked && existing.cardId !== lot.card_id) {
        throw new AlbumError(409, 'pocket_locked', 'That pocket is locked to another card.');
      }
      const mirror = Boolean(input.mirror);
      let copyIndex: number | null = null;
      if (!mirror) {
        const placed = await this.placementsOfLot(userId, input.lotId);
        const here = placed.find((p) => p.slot_id === existing?.id);
        if (here) return album;
        const used = new Set(placed.map((p) => p.copy_index));
        for (let c = 0; c < lot.quantity; c++) {
          if (!used.has(c)) {
            copyIndex = c;
            break;
          }
        }
        if (copyIndex === null) {
          throw new AlbumError(
            409,
            'copy_in_use',
            lot.quantity === 1
              ? 'That copy is already in another pocket.'
              : `All ${lot.quantity} copies are already in pockets.`,
            {
              placedAt: placed.map((p) => {
                const perPage = ALBUM_LAYOUTS[layoutOfRow(p)].perPage;
                const index = pocketIndexOf(p.page_number, p.slot_position, perPage);
                return {
                  binderId: p.binder_id,
                  binderName: p.binder_name,
                  slotId: p.slot_id,
                  index,
                  page: Math.floor(index / perPage) + 1,
                  pocket: (index % perPage) + 1,
                };
              }),
            }
          );
        }
      }
      await this.claim(album, userId, input.expectedVersion);
      const copyKey = copyIndex === null ? null : `${userId}:${lot.lot_id}:${copyIndex}`;
      const snapshot =
        existing && existing.cardId === lot.card_id && existing.cardSnapshot
          ? existing.cardSnapshot
          : JSON.stringify(snapshotFromLotCard(lot.card_id, lot.card_name, lot.card_json));
      const keepPrice =
        existing && existing.cardId === lot.card_id ? existing.marketPriceCents : null;
      try {
        if (existing) {
          await runDb(
            this.db,
            `UPDATE binder_slots SET kind = 'owned', card_id = ?, card_snapshot = ?, market_price_cents = ?,
               vault_lot_id = ?, copy_index = ?, copy_key = ?, is_mirror = ?, vacated_at = NULL, vacancy_reason = NULL
             WHERE id = ?`,
            [
              lot.card_id,
              snapshot,
              keepPrice,
              lot.lot_id,
              copyIndex,
              copyKey,
              mirror ? 1 : 0,
              existing.id,
            ]
          );
        } else {
          const place = placeOf(input.index, album.slotsPerPage);
          await runDb(
            this.db,
            `INSERT INTO binder_slots (binder_id, page_number, slot_position, card_id, card_snapshot, kind,
               vault_lot_id, copy_index, copy_key, is_mirror)
             VALUES (?, ?, ?, ?, ?, 'owned', ?, ?, ?, ?)`,
            [
              binderId,
              place.page_number,
              place.slot_position,
              lot.card_id,
              snapshot,
              lot.lot_id,
              copyIndex,
              copyKey,
              mirror ? 1 : 0,
            ]
          );
        }
      } catch (err) {
        if (String((err as Error).message).includes('UNIQUE')) {
          throw new AlbumError(409, 'copy_in_use', 'That copy is already in another pocket.');
        }
        throw err;
      }
      await this.growPages(album, input.index);
      return this.mustAlbum(binderId, userId);
    });
  }

  /**
   * A sold or removed copy leaves an intentional vacancy: the pocket keeps the
   * card it held and stays open until you fill it. A lot's placed copies never
   * outnumber the copies still held; when they do, the highest copy numbers
   * are vacated, so selling one of three placed copies vacates copy 3, while
   * selling a loose copy leaves every pocket alone. A kept copy numbered past
   * what is held takes a free lower number, so a later fill cannot place more
   * copies than you hold. A mirror empties only when no copy is held.
   */
  async reconcileVacancies(userId: number, binderId?: number): Promise<number> {
    let rows: {
      id: number;
      binder_id: number;
      vault_lot_id: string;
      copy_index: number | null;
      is_mirror: number;
      quantity: number | null;
      deleted_at: string | null;
      sold: number;
    }[];
    try {
      rows = await allDbRows(
        this.db,
        `SELECT s.id, s.binder_id, s.vault_lot_id, s.copy_index, s.is_mirror, l.quantity, l.deleted_at,
                EXISTS (SELECT 1 FROM vault_lot_sales v WHERE v.user_id = b.user_id AND v.lot_id = s.vault_lot_id
                        AND v.voided_at IS NULL) AS sold
           FROM binder_slots s
           JOIN binders b ON b.id = s.binder_id
           LEFT JOIN vault_lots l ON l.user_id = b.user_id AND l.lot_id = s.vault_lot_id
          WHERE b.user_id = ? AND s.kind = 'owned' AND s.vault_lot_id IS NOT NULL
            ${binderId !== undefined ? `AND s.vault_lot_id IN (SELECT vault_lot_id FROM binder_slots WHERE binder_id = ? AND kind = 'owned' AND vault_lot_id IS NOT NULL)` : ''}`,
        binderId !== undefined ? [userId, binderId] : [userId]
      );
    } catch (err) {
      // A database without the vault tables has no copies to reconcile.
      if (String((err as Error).message).includes('no such table')) return 0;
      throw err;
    }
    const heldOf = (r: (typeof rows)[number]) =>
      r.quantity != null && !r.deleted_at ? Math.max(0, r.quantity) : 0;
    const gone = rows.filter((r) => r.is_mirror && heldOf(r) === 0);
    const renumber: { id: number; binderId: number; copyIndex: number; copyKey: string }[] = [];
    const physical = new Map<string, typeof rows>();
    for (const r of rows) {
      if (r.is_mirror) continue;
      const list = physical.get(r.vault_lot_id) ?? [];
      list.push(r);
      physical.set(r.vault_lot_id, list);
    }
    for (const [lotId, list] of physical) {
      const held = heldOf(list[0]);
      list.sort((x, y) => (x.copy_index ?? 0) - (y.copy_index ?? 0) || x.id - y.id);
      const kept = list.slice(0, held);
      gone.push(...list.slice(held));
      const taken = new Set(
        kept.map((r) => r.copy_index).filter((c): c is number => c != null && c < held)
      );
      let next = 0;
      for (const r of kept) {
        if (r.copy_index != null && r.copy_index < held) continue;
        while (taken.has(next)) next++;
        taken.add(next);
        renumber.push({
          id: r.id,
          binderId: r.binder_id,
          copyIndex: next,
          copyKey: `${userId}:${lotId}:${next}`,
        });
      }
    }
    if (gone.length === 0 && renumber.length === 0) return 0;
    const at = this.nowIso();
    const touched = new Set<number>();
    for (const r of gone) {
      await runDb(
        this.db,
        `UPDATE binder_slots SET kind = 'vacant', copy_key = NULL, copy_index = NULL,
           vacated_at = ?, vacancy_reason = ? WHERE id = ? AND kind = 'owned'`,
        [at, r.sold ? 'sold' : 'removed', r.id]
      );
      touched.add(r.binder_id);
    }
    // Vacate first so a renumbered copy never collides with a key being freed.
    for (const r of renumber) {
      await runDb(
        this.db,
        `UPDATE binder_slots SET copy_index = ?, copy_key = ? WHERE id = ? AND kind = 'owned'`,
        [r.copyIndex, r.copyKey, r.id]
      );
      touched.add(r.binderId);
    }
    for (const id of touched) {
      await runDb(
        this.db,
        'UPDATE binders SET version = COALESCE(version, 1) + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [id]
      );
    }
    return gone.length;
  }

  /**
   * The next pocket you can fill. A planned or vacant pocket whose card you
   * already own an unplaced copy of comes first (it costs nothing), then the
   * cheapest planned price (unknown prices last), then the most recently used
   * album. With `cardId`, only pockets waiting for that card.
   */
  async nextAttainablePocket(
    userId: number,
    opts: { cardId?: string; game?: string } = {}
  ): Promise<NextPocket | null> {
    await this.reconcileVacancies(userId);
    const params: unknown[] = [userId];
    let filter = '';
    if (opts.cardId) {
      filter += ' AND s.card_id = ?';
      params.push(opts.cardId);
    }
    if (opts.game) {
      filter += ' AND b.game = ?';
      params.push(opts.game);
    }
    const pockets = await allDbRows<
      BinderSlotRow & {
        binder_name: string;
        game: string;
        layout: string | null;
        slots_per_page: number;
        binder_updated: string;
      }
    >(
      this.db,
      `SELECT s.*, b.name AS binder_name, b.game, b.layout, b.slots_per_page, b.updated_at AS binder_updated
         FROM binder_slots s JOIN binders b ON b.id = s.binder_id
        WHERE b.user_id = ? AND s.kind IN ('planned', 'vacant')${filter}`,
      params
    );
    if (pockets.length === 0) return null;
    const free = new Map<string, string>();
    try {
      const lots = await allDbRows<{ lot_id: string; card_id: string; free: number }>(
        this.db,
        `SELECT l.lot_id, l.card_id,
                l.quantity - (SELECT COUNT(*) FROM binder_slots s JOIN binders b ON b.id = s.binder_id
                               WHERE b.user_id = l.user_id AND s.vault_lot_id = l.lot_id
                                 AND s.copy_key IS NOT NULL) AS free
           FROM vault_lots l
          WHERE l.user_id = ? AND l.deleted_at IS NULL AND l.quantity > 0
          ORDER BY l.lot_id`,
        [userId]
      );
      for (const l of lots) if (l.free > 0 && !free.has(l.card_id)) free.set(l.card_id, l.lot_id);
    } catch (err) {
      if (!String((err as Error).message).includes('no such table')) throw err;
    }
    const ranked = pockets
      .map((p) => {
        const perPage = ALBUM_LAYOUTS[layoutOfRow(p)].perPage;
        return { p, perPage, index: pocketIndexOf(p.page_number, p.slot_position, perPage) };
      })
      .sort((x, y) => {
        const ox = free.has(x.p.card_id) ? 0 : 1;
        const oy = free.has(y.p.card_id) ? 0 : 1;
        if (ox !== oy) return ox - oy;
        const px = x.p.market_price_cents ?? Number.POSITIVE_INFINITY;
        const py = y.p.market_price_cents ?? Number.POSITIVE_INFINITY;
        if (px !== py) return px - py;
        if (x.p.binder_updated !== y.p.binder_updated) {
          return x.p.binder_updated < y.p.binder_updated ? 1 : -1;
        }
        return x.p.binder_id - y.p.binder_id || x.index - y.index;
      });
    const best = ranked[0];
    const snap = parseJson<SnapshotLike>(best.p.card_snapshot) ?? {};
    const lotId = free.get(best.p.card_id) ?? null;
    return {
      binderId: best.p.binder_id,
      binderName: best.p.binder_name,
      game: best.p.game,
      layout: layoutOfRow(best.p),
      slotId: best.p.id,
      index: best.index,
      page: Math.floor(best.index / best.perPage) + 1,
      pocket: (best.index % best.perPage) + 1,
      kind: best.p.kind === 'vacant' ? 'vacant' : 'planned',
      cardId: best.p.card_id,
      cardName: str(snap.cardName) ?? str(snap.name),
      imageSmall: str(snap.imageSmall),
      plannedPriceCents: best.p.market_price_cents,
      reason: lotId ? 'owned_copy' : 'planned',
      lotId,
      candidates: ranked.length,
    };
  }

  /** Preview (`dryRun`) or apply a new page layout. */
  changeLayout(
    binderId: number,
    userId: number,
    input: {
      layout: AlbumLayout;
      expectedVersion?: number;
      dryRun?: boolean;
      resolution?: ReflowResolution;
    }
  ): Promise<{ plan: ReflowPlan; binder: Album }> {
    return this.exclusive(async () => {
      const album = await this.mustAlbum(binderId, userId);
      const plan = planReflow(
        album.slots.map((s) => ({ id: s.id, index: s.index, locked: s.locked })),
        album.layout,
        input.layout,
        album.pages,
        input.resolution
      );
      if (input.dryRun) return { plan, binder: album };
      if (input.expectedVersion === undefined) {
        throw new AlbumError(422, 'version_required', 'Send the version you are changing.');
      }
      this.assertFresh(album, input.expectedVersion);
      if (plan.conflicts.length > 0 && !input.resolution) {
        throw new AlbumError(
          422,
          'needs_resolution',
          'Some locked pockets have no matching spot on the new page.',
          { plan }
        );
      }
      await this.claim(album, userId, input.expectedVersion);
      const dims = ALBUM_LAYOUTS[input.layout];
      await this.writePositions(plan.placements, dims.perPage);
      if (input.resolution === 'unlock') {
        for (const c of plan.conflicts) {
          await runDb(this.db, 'UPDATE binder_slots SET locked = 0 WHERE id = ?', [c.id]);
        }
      }
      await runDb(
        this.db,
        'UPDATE binders SET layout = ?, slots_per_page = ?, pages = ? WHERE id = ?',
        [input.layout, dims.perPage, plan.pages, binderId]
      );
      return { plan, binder: await this.mustAlbum(binderId, userId) };
    });
  }

  /** Rename, retheme, add pages or choose a cover (a swatch, or art of a card in the album). */
  updateAlbum(
    binderId: number,
    userId: number,
    input: {
      expectedVersion?: number;
      name?: string;
      themeDescription?: string | null;
      pages?: number;
      cover?: { kind: 'swatch'; id: string } | { kind: 'art'; cardId: string } | null;
    }
  ): Promise<Album> {
    return this.exclusive(async () => {
      const album = await this.mustAlbum(binderId, userId);
      this.assertFresh(album, input.expectedVersion);
      const sets: string[] = [];
      const values: unknown[] = [];
      if (input.name !== undefined) {
        sets.push('name = ?');
        values.push(input.name);
      }
      if (input.themeDescription !== undefined) {
        sets.push('theme_description = ?');
        values.push(input.themeDescription);
      }
      if (input.pages !== undefined) {
        const lastUsed = Math.max(-1, ...album.slots.map((s) => s.index));
        const needed = Math.ceil((lastUsed + 1) / album.slotsPerPage);
        if (input.pages < needed) {
          throw new AlbumError(
            422,
            'pages_in_use',
            `Page ${needed} still holds cards. Move them before removing pages.`
          );
        }
        sets.push('pages = ?');
        values.push(Math.min(MAX_ALBUM_PAGES, Math.max(1, input.pages)));
      }
      if (input.cover !== undefined) {
        let cover: AlbumCover | null = null;
        if (input.cover?.kind === 'art') {
          const cardId = input.cover.cardId;
          const pocket = album.slots.find((s) => s.cardId === cardId && s.kind !== 'vacant');
          if (!pocket) {
            throw new AlbumError(
              422,
              'cover_not_in_album',
              'A cover can use the art of a card in this album.'
            );
          }
          const snap = parseJson<SnapshotLike>(pocket.cardSnapshot) ?? {};
          cover = {
            kind: 'art',
            cardId: pocket.cardId,
            cardName: str(snap.cardName) ?? str(snap.name),
            image: str(snap.imageLarge) ?? str(snap.imageSmall),
          };
        } else if (input.cover?.kind === 'swatch') {
          cover = { kind: 'swatch', id: input.cover.id };
        }
        sets.push('cover_json = ?');
        values.push(cover ? JSON.stringify(cover) : null);
      }
      if (sets.length === 0) return album;
      await this.claim(album, userId, input.expectedVersion);
      values.push(binderId, userId);
      await runDb(
        this.db,
        `UPDATE binders SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`,
        values
      );
      return this.mustAlbum(binderId, userId);
    });
  }

  /** Turn the private read-only preview link on (a fresh token) or off. */
  async setShared(binderId: number, userId: number, on: boolean): Promise<string | null> {
    await this.mustAlbum(binderId, userId);
    const token = on ? this.newToken() : null;
    await runDb(this.db, 'UPDATE binders SET share_token = ? WHERE id = ? AND user_id = ?', [
      token,
      binderId,
      userId,
    ]);
    return token;
  }

  /** The read-only preview: cards and layout only, no prices, costs, notes or account data. */
  async getSharedAlbum(token: string): Promise<SharedAlbum | undefined> {
    if (!token || token.length < 16) return undefined;
    const row = await getDbRow<BinderRow>(this.db, 'SELECT * FROM binders WHERE share_token = ?', [
      token,
    ]);
    if (!row) return undefined;
    await this.reconcileVacancies(row.user_id, row.id);
    const binder = await this.getBinderWithSlots(row.id, row.user_id);
    if (!binder) return undefined;
    const album = this.toAlbum(binder);
    const cover =
      album.cover?.kind === 'art'
        ? { kind: 'art' as const, cardId: album.cover.cardId, image: album.cover.image ?? null }
        : album.cover;
    return {
      name: album.name,
      game: album.game,
      layout: album.layout,
      rows: album.rows,
      cols: album.cols,
      pages: album.pages,
      themeDescription: album.themeDescription,
      cover: cover ?? null,
      pockets: album.slots.map((s) => {
        const snap = parseJson<SnapshotLike>(s.cardSnapshot) ?? {};
        return {
          index: s.index,
          kind: s.kind,
          mirror: s.mirror,
          cardId: s.cardId,
          cardName: str(snap.cardName) ?? str(snap.name),
          cardNumber: str(snap.cardNumber) ?? str(snap.number),
          setName: str(snap.setName),
          imageSmall: str(snap.imageSmall),
          imageLarge: str(snap.imageLarge),
        };
      }),
    };
  }
}
