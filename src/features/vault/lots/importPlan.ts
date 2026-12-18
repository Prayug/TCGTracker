/**
 * CSV import for the vault: map columns, preview, deduplicate against the
 * lots already held, and apply everything as ONE vault transaction or nothing.
 *
 * A row the importer cannot read is an error, and a file with any error is
 * not applied at all: a damaged file never half-changes a collection.
 */
import {
  VAULT_ACQUISITIONS,
  VAULT_LIMITS,
  activeSales,
  parseMoneyToCents,
  parseVaultLotInput,
} from '@tcgtracker/shared';
import type {
  CostBasis,
  VaultAcquisition,
  VaultGame,
  VaultGrade,
  VaultLot,
  VaultLotInput,
  VaultLotOperation,
  VaultLotSaleInput,
} from '@tcgtracker/shared';
import { PRIVATE_COLUMNS, parseCsv, unprotectCell } from './csv';

export const IMPORT_FIELDS = [
  'record',
  'lotId',
  'game',
  'cardId',
  'cardName',
  'setId',
  'setName',
  'number',
  'imageUrl',
  'variant',
  'condition',
  'quantity',
  'costState',
  'unitCost',
  'acquisition',
  'acquiredAt',
  'notes',
  'gradeCompany',
  'grade',
  'certNumber',
  'saleId',
  'saleUnitPrice',
  'saleFees',
  'soldAt',
] as const;

export type ImportField = (typeof IMPORT_FIELDS)[number];

/** Field -> column index. A field that is absent is not in the file. */
export type ColumnMapping = Partial<Record<ImportField, number>>;

export const FIELD_LABEL: Record<ImportField, string> = {
  record: 'Row type (lot or sale)',
  lotId: 'Lot id',
  game: 'Game',
  cardId: 'Card id',
  cardName: 'Card name',
  setId: 'Set code',
  setName: 'Set name',
  number: 'Card number',
  imageUrl: 'Image link',
  variant: 'Finish / variant',
  condition: 'Condition',
  quantity: 'Quantity',
  costState: 'Cost state',
  unitCost: 'Paid per copy',
  acquisition: 'How acquired',
  acquiredAt: 'Acquired on',
  notes: 'Notes',
  gradeCompany: 'Grading company',
  grade: 'Grade',
  certNumber: 'Cert number',
  saleId: 'Sale id',
  saleUnitPrice: 'Sold per copy',
  saleFees: 'Sale fees',
  soldAt: 'Sold on',
};

/** Header names people use for each field, compared after lower-casing and squashing spaces. */
const SYNONYMS: Record<ImportField, string[]> = {
  record: ['record', 'row type', 'type'],
  lotId: ['lot_id', 'lot id', 'lot'],
  game: ['game', 'tcg'],
  cardId: ['card_id', 'card id', 'id', 'catalog id', 'catalog_id'],
  cardName: ['card_name', 'card name', 'name', 'card', 'product name'],
  setId: ['set_id', 'set id', 'set code', 'set_code'],
  setName: ['set_name', 'set name', 'set', 'expansion'],
  number: ['number', 'card number', 'no', 'no.', 'collector number', '#'],
  imageUrl: ['image_url', 'image', 'image url'],
  variant: ['variant', 'finish', 'printing', 'foil'],
  condition: ['condition', 'cond'],
  quantity: ['quantity', 'qty', 'count', 'copies'],
  costState: ['cost_state', 'cost state'],
  unitCost: [
    'unit_cost',
    'unit cost',
    'price paid',
    'paid',
    'purchase price',
    'cost',
    'paid per copy',
  ],
  acquisition: ['acquisition', 'how acquired', 'source'],
  acquiredAt: [
    'acquired_at',
    'acquired',
    'acquired on',
    'date acquired',
    'purchase date',
    'purchased',
    'date',
  ],
  notes: ['notes', 'note', 'comments', 'comment'],
  gradeCompany: ['grade_company', 'grading company', 'grader', 'company'],
  grade: ['grade'],
  certNumber: ['cert_number', 'cert', 'cert number', 'certificate'],
  saleId: ['sale_id', 'sale id'],
  saleUnitPrice: ['sale_unit_price', 'sold price', 'sale price', 'sold per copy'],
  saleFees: ['sale_fees', 'fees', 'sale fees'],
  soldAt: ['sold_at', 'sold on', 'sale date', 'sold'],
};

const squash = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** True when the header is exactly the private export's, so its protective apostrophes come off. */
export function isPrivateExport(headers: readonly string[]): boolean {
  return (
    headers.length === PRIVATE_COLUMNS.length &&
    headers.every((h, i) => squash(h) === PRIVATE_COLUMNS[i])
  );
}

export function suggestMapping(headers: readonly string[]): ColumnMapping {
  const mapping: ColumnMapping = {};
  const taken = new Set<number>();
  for (const field of IMPORT_FIELDS) {
    const names = SYNONYMS[field];
    const index = headers.findIndex((h, i) => !taken.has(i) && names.includes(squash(h)));
    if (index >= 0) {
      mapping[field] = index;
      taken.add(index);
    }
  }
  return mapping;
}

const CONDITIONS: Record<string, string> = {
  raw: 'raw',
  nm: 'near-mint',
  'near mint': 'near-mint',
  'near-mint': 'near-mint',
  mint: 'near-mint',
  lp: 'lightly-played',
  'lightly played': 'lightly-played',
  'lightly-played': 'lightly-played',
  mp: 'moderately-played',
  'moderately played': 'moderately-played',
  'moderately-played': 'moderately-played',
  hp: 'heavily-played',
  'heavily played': 'heavily-played',
  'heavily-played': 'heavily-played',
  dmg: 'damaged',
  damaged: 'damaged',
};

const GAMES: Record<string, VaultGame> = {
  pokemon: 'pokemon',
  pokémon: 'pokemon',
  onepiece: 'onepiece',
  'one piece': 'onepiece',
};

/** ISO 8601 date or date-time, as typed. Kept verbatim so dates round-trip exactly. */
const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function validIsoDate(text: string): boolean {
  if (!ISO_DATE.test(text)) return false;
  return !Number.isNaN(Date.parse(text.length === 10 ? `${text}T00:00:00Z` : text));
}

export interface ImportOptions {
  /** Game for rows that do not name one: the vault the collector is looking at. */
  game: VaultGame;
  /** Mints ids for lots and sales the file does not carry. */
  newId: (prefix: 'vault' | 'sale') => string;
  /** Identical rows with no lot id: skip all but the first (default), or keep each as its own lot. */
  repeatedRows?: 'skip' | 'keep';
  /** A paid amount of exactly 0 with no cost state: a real $0 (gift or pull, default) or not recorded. */
  zeroCost?: 'known' | 'unknown';
}

export interface ImportRowError {
  /** 1-based line of the data row in the file, counting the header as line 1. */
  line: number;
  message: string;
}

export interface ImportPlan {
  /** A problem with the whole file. Nothing can be applied. */
  fatal: string | null;
  headers: string[];
  dataRows: number;
  /** Lots to create, sold copies included (the sales below take them out again). */
  creates: VaultLotInput[];
  sales: Array<{ lotId: string; sale: VaultLotSaleInput }>;
  /** Copies that will be held after the import. */
  copies: number;
  /** Rows matching a lot already in the vault (same lot id, or the same acquisition). */
  existing: number;
  /** Sale rows for a lot already in the vault: not imported; the vault's record of that lot is kept. */
  existingSales: number;
  /** Of `existingSales`, those whose sale id the vault's lot does not record. */
  existingSalesNotRecorded: number;
  /** Identical rows inside the file that were skipped. */
  repeated: number;
  /** Rows recording a confirmed $0.00 cost. */
  zeroCostRows: number;
  errors: ImportRowError[];
  /** The operations `applyImportPlan` sends, in order. */
  ops: VaultLotOperation[];
}

/** Everything that makes two records the same acquisition, minus ids and bookkeeping. */
function acquisitionKey(lot: {
  game: VaultGame;
  cardId: string;
  variant?: string | null;
  condition: string;
  quantity: number;
  cost: CostBasis;
  acquiredAt?: string | null;
  notes?: string | null;
  grade?: VaultGrade | null;
}): string {
  return JSON.stringify([
    lot.game,
    lot.cardId,
    lot.variant ?? null,
    lot.condition,
    lot.quantity,
    lot.cost.state,
    lot.cost.state === 'unknown' ? null : lot.cost.unitCents,
    lot.acquiredAt ?? null,
    lot.notes ?? null,
    lot.grade ? [lot.grade.company, lot.grade.grade, lot.grade.certNumber ?? null] : null,
  ]);
}

function emptyPlan(headers: string[], fatal: string | null, dataRows = 0): ImportPlan {
  return {
    fatal,
    headers,
    dataRows,
    creates: [],
    sales: [],
    copies: 0,
    existing: 0,
    existingSales: 0,
    existingSalesNotRecorded: 0,
    repeated: 0,
    zeroCostRows: 0,
    errors: [],
    ops: [],
  };
}

/** Read the header row only, for the mapping step. */
export function readHeaders(
  text: string
): { ok: true; headers: string[] } | { ok: false; error: string } {
  const parsed = parseCsv(text);
  if (!parsed.ok) return parsed;
  if (parsed.rows.length === 0) return { ok: false, error: 'The file is empty.' };
  return { ok: true, headers: parsed.rows[0].map((h) => h.trim()) };
}

interface PendingLot {
  line: number;
  input: VaultLotInput;
  held: number;
  key: string;
  explicitId: boolean;
}

/**
 * Build what an import would do, changing nothing. `existing` is every lot the
 * vault holds for the account, deleted ones included (a deleted lot's id is
 * still taken).
 */
export function buildImportPlan(
  text: string,
  mapping: ColumnMapping,
  existing: readonly VaultLot[],
  options: ImportOptions
): ImportPlan {
  const parsed = parseCsv(text);
  if (!parsed.ok) return emptyPlan([], `This file could not be read. ${parsed.error}`);
  if (parsed.rows.length === 0) return emptyPlan([], 'The file is empty.');
  const headers = parsed.rows[0].map((h) => h.trim());
  const body = parsed.rows.slice(1);
  const plan = emptyPlan(headers, null, body.length);
  if (body.length === 0) return { ...plan, fatal: 'The file has a header but no rows.' };
  const hasCard =
    mapping.cardId !== undefined || (mapping.setId !== undefined && mapping.number !== undefined);
  if (!hasCard) {
    return {
      ...plan,
      fatal:
        'Choose the column holding the card id (for example swsh7-215), or the set code and card number columns.',
    };
  }
  if (mapping.cardName === undefined)
    return { ...plan, fatal: 'Choose the column holding the card name.' };
  const own = isPrivateExport(headers);
  const repeatedRows = options.repeatedRows ?? 'skip';
  const zeroCost = options.zeroCost ?? 'known';

  const existingById = new Map(existing.map((l) => [l.lotId, l]));
  const existingIds = new Set(existingById.keys());
  // A held lot matches a row listing the copies it holds now, or the copies it
  // was acquired with (held plus sold): a spreadsheet of purchases is not
  // re-added because some copies were sold in the app since.
  const existingKeys = new Set<string>();
  for (const l of existing) {
    if (l.deletedAt !== null || l.quantity <= 0) continue;
    existingKeys.add(acquisitionKey(l));
    const sold = activeSales(l).reduce((n, s) => n + s.quantity, 0);
    if (sold > 0) existingKeys.add(acquisitionKey({ ...l, quantity: l.quantity + sold }));
  }
  const lots = new Map<string, PendingLot>();
  const skippedLotIds = new Set<string>();
  const seenKeys = new Set<string>();
  const saleRows: Array<{ line: number; lotId: string; sale: VaultLotSaleInput }> = [];
  const saleIds = new Set<string>();

  body.forEach((cells, index) => {
    const line = index + 2;
    const fail = (message: string) => void plan.errors.push({ line, message });
    if (cells.length > headers.length)
      return fail(`${cells.length} values for ${headers.length} columns.`);
    const get = (field: ImportField): string => {
      const at = mapping[field];
      if (at === undefined) return '';
      const raw = (cells[at] ?? '').trim();
      return own ? unprotectCell(raw).trim() : raw;
    };
    const record = get('record').toLowerCase() || 'lot';
    if (record !== 'lot' && record !== 'sale')
      return fail(`Row type "${get('record')}" is not lot or sale.`);

    if (record === 'sale') {
      const lotId = get('lotId');
      if (!lotId) return fail('A sale row must name its lot id.');
      const quantity = Number(get('quantity'));
      if (!Number.isSafeInteger(quantity) || quantity < 1)
        return fail('A sale needs a whole number of copies, 1 or more.');
      const unitPriceCents = parseMoneyToCents(get('saleUnitPrice'));
      if (unitPriceCents === null)
        return fail('A sale needs the price per copy, for example 52.00.');
      const feesText = get('saleFees');
      const feesCents = feesText === '' ? 0 : parseMoneyToCents(feesText);
      if (feesCents === null) return fail(`Sale fees "${feesText}" is not an amount.`);
      const soldAt = get('soldAt');
      if (!validIsoDate(soldAt)) return fail('A sale needs the date it sold, as YYYY-MM-DD.');
      const saleId = get('saleId') || options.newId('sale');
      if (saleIds.has(saleId)) return fail(`Sale id ${saleId} appears twice.`);
      saleIds.add(saleId);
      const notes = get('notes');
      saleRows.push({
        line,
        lotId,
        sale: { saleId, quantity, unitPriceCents, feesCents, soldAt, notes: notes || null },
      });
      return;
    }

    const setId = get('setId');
    const number = get('number');
    const cardId = get('cardId') || (setId && number ? `${setId}-${number}` : '');
    if (!cardId) return fail('No card id.');
    const cardName = get('cardName');
    if (!cardName) return fail('No card name.');
    const gameText = get('game');
    const game = gameText ? GAMES[squash(gameText)] : options.game;
    if (!game) return fail(`Game "${gameText}" is not Pokémon or One Piece.`);
    const conditionText = get('condition');
    const condition = conditionText ? CONDITIONS[squash(conditionText)] : 'near-mint';
    if (!condition)
      return fail(`Condition "${conditionText}" is not one of NM, LP, MP, HP, DMG or raw.`);
    const quantityText = get('quantity');
    const held = quantityText === '' ? 1 : Number(quantityText);
    if (!Number.isSafeInteger(held) || held < 0)
      return fail(`Quantity "${quantityText}" is not a whole number of copies.`);

    const costText = get('unitCost');
    const cents = costText === '' ? null : parseMoneyToCents(costText);
    if (costText !== '' && cents === null) return fail(`Paid "${costText}" is not an amount.`);
    const stateText = squash(get('costState'));
    let cost: CostBasis;
    if (stateText === '') {
      if (cents === null) cost = { state: 'unknown' };
      else if (cents === 0 && zeroCost === 'unknown') cost = { state: 'unknown' };
      else cost = { state: 'known', unitCents: cents };
    } else if (stateText === 'unknown') {
      if (cents !== null) return fail('Cost state is unknown but the row has an amount.');
      cost = { state: 'unknown' };
    } else if (stateText === 'known' || stateText === 'legacy_unverified') {
      if (cents === null) return fail(`Cost state ${stateText} needs the amount paid per copy.`);
      cost = { state: stateText, unitCents: cents };
    } else {
      return fail(`Cost state "${get('costState')}" is not known, unknown or legacy_unverified.`);
    }
    if (cost.state === 'known' && cost.unitCents === 0) plan.zeroCostRows += 1;

    const acquisitionText = get('acquisition').toLowerCase();
    if (acquisitionText && !VAULT_ACQUISITIONS.includes(acquisitionText as VaultAcquisition)) {
      return fail(
        `How acquired "${get('acquisition')}" is not purchase, gift, pull, trade or other.`
      );
    }
    const acquiredAt = get('acquiredAt');
    if (acquiredAt && !validIsoDate(acquiredAt))
      return fail(`Date "${acquiredAt}" is not YYYY-MM-DD.`);
    const company = get('gradeCompany');
    const gradeText = get('grade');
    if (Boolean(company) !== Boolean(gradeText))
      return fail('A graded copy needs both the company and the grade.');
    const grade: VaultGrade | null = company
      ? { company, grade: gradeText, certNumber: get('certNumber') || null }
      : null;
    const variant = get('variant') || null;
    const notes = get('notes') || null;
    const setName = get('setName');
    const image = get('imageUrl');
    const card: Record<string, unknown> = { id: cardId, name: cardName };
    if (number) card.number = number;
    if (setId || setName)
      card.set = { ...(setId ? { id: setId } : {}), ...(setName ? { name: setName } : {}) };
    if (image) card.images = { small: image, large: image };

    const explicitId = get('lotId');
    const key = acquisitionKey({
      game,
      cardId,
      variant,
      condition,
      quantity: held,
      cost,
      acquiredAt: acquiredAt || null,
      notes,
      grade,
    });
    if (explicitId) {
      if (existingIds.has(explicitId)) {
        plan.existing += 1;
        skippedLotIds.add(explicitId);
        return;
      }
      const prior = lots.get(explicitId);
      if (prior) {
        if (prior.key === key) {
          plan.repeated += 1;
          return;
        }
        return fail(`Lot id ${explicitId} appears twice with different details.`);
      }
    } else {
      if (existingKeys.has(key)) {
        plan.existing += 1;
        return;
      }
      if (seenKeys.has(key) && repeatedRows === 'skip') {
        plan.repeated += 1;
        return;
      }
    }
    seenKeys.add(key);
    const lotId = explicitId || options.newId('vault');
    lots.set(lotId, {
      line,
      held,
      key,
      explicitId: Boolean(explicitId),
      input: {
        lotId,
        game,
        cardId,
        cardName,
        variant,
        condition,
        quantity: held,
        cost,
        acquisition: (acquisitionText || null) as VaultAcquisition | null,
        acquiredAt: acquiredAt || null,
        notes,
        grade,
        card,
      },
    });
  });

  // Sales add their copies back to the lot they came out of.
  const salesByLot = new Map<string, Array<{ line: number; sale: VaultLotSaleInput }>>();
  for (const s of saleRows) {
    const inVault = existingById.get(s.lotId);
    if (skippedLotIds.has(s.lotId) || (inVault && !lots.has(s.lotId))) {
      // Part of a lot already in the vault: counted, and that lot is left as it is.
      plan.existingSales += 1;
      if (!inVault || !activeSales(inVault).some((x) => x.saleId === s.sale.saleId)) {
        plan.existingSalesNotRecorded += 1;
      }
      continue;
    }
    const pending = lots.get(s.lotId);
    if (!pending) {
      plan.errors.push({
        line: s.line,
        message: `Sale for lot ${s.lotId}, which is not in this file.`,
      });
      continue;
    }
    const list = salesByLot.get(s.lotId) ?? [];
    list.push({ line: s.line, sale: s.sale });
    salesByLot.set(s.lotId, list);
  }

  for (const pending of lots.values()) {
    const sold = (salesByLot.get(pending.input.lotId) ?? []).reduce(
      (n, s) => n + s.sale.quantity,
      0
    );
    const quantity = pending.held + sold;
    if (quantity < 1) {
      plan.errors.push({
        line: pending.line,
        message: 'No copies held and no sales: nothing to record.',
      });
      continue;
    }
    const input = { ...pending.input, quantity };
    const checked = parseVaultLotInput(input);
    if (!checked.ok) {
      const issue = checked.issues[0];
      plan.errors.push({ line: pending.line, message: `${issue.path} ${issue.message}`.trim() });
      continue;
    }
    plan.creates.push(checked.value);
    plan.copies += pending.held;
  }
  for (const [lotId, list] of salesByLot) {
    for (const s of list) plan.sales.push({ lotId, sale: s.sale });
  }
  plan.ops = [
    ...plan.creates.map((lot): VaultLotOperation => ({ type: 'lot.create', lot })),
    ...plan.sales.map(
      (s): VaultLotOperation => ({ type: 'lot.sell', lotId: s.lotId, sale: s.sale })
    ),
  ];
  if (plan.ops.length > VAULT_LIMITS.opsPerMutation) {
    plan.fatal = `This file makes ${plan.ops.length.toLocaleString()} changes; one import can make at most ${VAULT_LIMITS.opsPerMutation.toLocaleString()}. Split it into smaller files.`;
  }
  return plan;
}

/** Whether the plan can be applied: no file problem, no row errors, something to do. */
export function canApply(plan: ImportPlan): boolean {
  return plan.fatal === null && plan.errors.length === 0 && plan.ops.length > 0;
}

/** The part of the vault client an import needs. */
export interface ImportTarget {
  applyTransaction(input: { ops: VaultLotOperation[]; kind?: 'import'; label?: string | null }): {
    mutationId: string;
  };
}

/**
 * Apply the whole plan as one transaction. Throws (and changes nothing) when
 * the plan has any problem or the vault refuses any part of it.
 */
export function applyImportPlan(target: ImportTarget, plan: ImportPlan, label: string): string {
  if (!canApply(plan)) {
    throw new Error(
      plan.fatal ??
        (plan.errors.length ? 'Fix the rows listed before importing.' : 'Nothing to import.')
    );
  }
  return target.applyTransaction({ ops: plan.ops, kind: 'import', label }).mutationId;
}
