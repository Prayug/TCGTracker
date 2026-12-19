import { isValidCostBasis } from './costBasis';
import { isCents } from './money';
import {
  VAULT_ACQUISITIONS,
  VAULT_CLIENT_MUTATION_KINDS,
  VAULT_GAMES,
  VAULT_LINK_KINDS,
} from './types';
import type {
  CostBasis,
  VaultAcquisition,
  VaultGame,
  VaultGrade,
  VaultLinkKind,
  VaultLotInput,
  VaultLotLinkInput,
  VaultLotPatch,
  VaultLotSaleInput,
  VaultMutation,
  VaultMutationBatchRequest,
  VaultMutationKind,
  VaultOperation,
  VaultValidationIssue,
} from './types';

export const VAULT_LIMITS = {
  idLength: 200,
  cardNameLength: 500,
  variantLength: 100,
  conditionLength: 60,
  notesLength: 5000,
  labelLength: 200,
  refLength: 500,
  dateLength: 40,
  /** Serialized size of one `card`, `extra` or link `data` object. */
  blobChars: 512_000,
  quantity: 100_000,
  opsPerMutation: 2000,
  mutationsPerBatch: 200,
  linksPerLot: 200,
} as const;

/** Device ids with this prefix are the server's own writers (legacy sync, legacy import). */
export const VAULT_SERVER_DEVICE_PREFIX = 'server:';

export type Parsed<T> = { ok: true; value: T } | { ok: false; issues: VaultValidationIssue[] };

class Issues {
  readonly list: VaultValidationIssue[] = [];
  add(path: string, message: string): undefined {
    // A few hundred issues say everything a client needs; do not echo a hostile payload back.
    if (this.list.length < 100) this.list.push({ path, message });
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

/** Ids are opaque: any printable text, so ids minted by older clients stay valid. */
export function isVaultId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= VAULT_LIMITS.idLength &&
    value.trim() === value &&
    !hasControlChars(value)
  );
}

export function isVaultGame(value: unknown): value is VaultGame {
  return typeof value === 'string' && (VAULT_GAMES as readonly string[]).includes(value);
}

function id(issues: Issues, path: string, value: unknown): string | undefined {
  if (isVaultId(value)) return value;
  return issues.add(
    path,
    `must be 1 to ${VAULT_LIMITS.idLength} printable characters with no surrounding spaces`
  );
}

function text(
  issues: Issues,
  path: string,
  value: unknown,
  max: number,
  options: { allowEmpty?: boolean } = {}
): string | undefined {
  if (typeof value !== 'string') return issues.add(path, 'must be text');
  if (value.length > max) return issues.add(path, `must be at most ${max} characters`);
  if (!options.allowEmpty && value.trim() === '') return issues.add(path, 'must not be blank');
  return value;
}

function nullableText(
  issues: Issues,
  path: string,
  value: unknown,
  max: number
): string | null | undefined {
  if (value === null) return null;
  return text(issues, path, value, max, { allowEmpty: true });
}

function date(issues: Issues, path: string, value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length > VAULT_LIMITS.dateLength ||
    !Number.isFinite(Date.parse(value))
  ) {
    return issues.add(path, 'must be an ISO date or date-time');
  }
  return value;
}

function nullableDate(issues: Issues, path: string, value: unknown): string | null | undefined {
  if (value === null) return null;
  return date(issues, path, value);
}

function integer(
  issues: Issues,
  path: string,
  value: unknown,
  min: number,
  max: number
): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    return issues.add(path, `must be a whole number from ${min} to ${max}`);
  }
  return value;
}

function cents(issues: Issues, path: string, value: unknown): number | undefined {
  if (isCents(value)) return value;
  return issues.add(path, 'must be a whole number of cents, zero or more');
}

function blob(
  issues: Issues,
  path: string,
  value: unknown
): Record<string, unknown> | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return issues.add(path, 'must be an object or null');
  let size: number;
  try {
    size = JSON.stringify(value).length;
  } catch {
    return issues.add(path, 'must be plain JSON');
  }
  if (size > VAULT_LIMITS.blobChars) {
    return issues.add(path, `must serialize to at most ${VAULT_LIMITS.blobChars} characters`);
  }
  return value;
}

function cost(issues: Issues, path: string, value: unknown): CostBasis | undefined {
  if (!isValidCostBasis(value)) {
    return issues.add(
      path,
      'must be {state:"known",unitCents}, {state:"unknown"} or {state:"legacy_unverified",unitCents}'
    );
  }
  return value.state === 'unknown'
    ? { state: 'unknown' }
    : { state: value.state, unitCents: value.unitCents };
}

function grade(issues: Issues, path: string, value: unknown): VaultGrade | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return issues.add(path, 'must be an object or null');
  const company = text(issues, `${path}.company`, value.company, 40);
  const gradeText = text(issues, `${path}.grade`, value.grade, 40);
  const cert =
    value.certNumber === undefined || value.certNumber === null
      ? null
      : text(issues, `${path}.certNumber`, value.certNumber, 80);
  if (company === undefined || gradeText === undefined || cert === undefined) return undefined;
  return { company, grade: gradeText, certNumber: cert };
}

function acquisition(
  issues: Issues,
  path: string,
  value: unknown
): VaultAcquisition | null | undefined {
  if (value === null) return null;
  if (typeof value === 'string' && (VAULT_ACQUISITIONS as readonly string[]).includes(value)) {
    return value as VaultAcquisition;
  }
  return issues.add(path, `must be one of ${VAULT_ACQUISITIONS.join(', ')} or null`);
}

function link(issues: Issues, path: string, value: unknown): VaultLotLinkInput | undefined {
  if (!isRecord(value)) return issues.add(path, 'must be an object');
  const linkId = id(issues, `${path}.linkId`, value.linkId);
  const kind =
    typeof value.kind === 'string' && (VAULT_LINK_KINDS as readonly string[]).includes(value.kind)
      ? (value.kind as VaultLinkKind)
      : issues.add(`${path}.kind`, `must be one of ${VAULT_LINK_KINDS.join(', ')}`);
  const ref = text(issues, `${path}.ref`, value.ref, VAULT_LIMITS.refLength);
  const data = value.data === undefined ? null : blob(issues, `${path}.data`, value.data);
  if (linkId === undefined || kind === undefined || ref === undefined || data === undefined) {
    return undefined;
  }
  return { linkId, kind, ref, data };
}

/** The editable fields shared by `lot.create` and `lot.update`. Absent keys stay absent. */
function patchFields(
  issues: Issues,
  path: string,
  value: Record<string, unknown>,
  minQuantity: number
): VaultLotPatch | undefined {
  const patch: VaultLotPatch = {};
  const before = issues.list.length;
  const has = (key: string) => value[key] !== undefined;

  if (has('cardId')) patch.cardId = text(issues, `${path}.cardId`, value.cardId, 200);
  if (has('cardName')) {
    patch.cardName = text(issues, `${path}.cardName`, value.cardName, VAULT_LIMITS.cardNameLength);
  }
  if (has('variant')) {
    patch.variant = nullableText(issues, `${path}.variant`, value.variant, 100);
    if (patch.variant === '') patch.variant = null;
  }
  if (has('condition')) {
    patch.condition = text(
      issues,
      `${path}.condition`,
      value.condition,
      VAULT_LIMITS.conditionLength
    );
  }
  if (has('quantity')) {
    patch.quantity = integer(
      issues,
      `${path}.quantity`,
      value.quantity,
      minQuantity,
      VAULT_LIMITS.quantity
    );
  }
  if (has('cost')) patch.cost = cost(issues, `${path}.cost`, value.cost);
  if (has('acquisition')) {
    patch.acquisition = acquisition(issues, `${path}.acquisition`, value.acquisition);
  }
  if (has('acquiredAt')) {
    patch.acquiredAt = nullableDate(issues, `${path}.acquiredAt`, value.acquiredAt);
  }
  if (has('notes')) {
    patch.notes = nullableText(issues, `${path}.notes`, value.notes, VAULT_LIMITS.notesLength);
  }
  if (has('grade')) patch.grade = grade(issues, `${path}.grade`, value.grade);
  if (has('card')) patch.card = blob(issues, `${path}.card`, value.card);
  if (has('extra')) patch.extra = blob(issues, `${path}.extra`, value.extra);

  return issues.list.length === before ? patch : undefined;
}

function lotInput(issues: Issues, path: string, value: unknown): VaultLotInput | undefined {
  if (!isRecord(value)) return issues.add(path, 'must be an object');
  const before = issues.list.length;
  const lotId = id(issues, `${path}.lotId`, value.lotId);
  const game = isVaultGame(value.game)
    ? value.game
    : issues.add(`${path}.game`, `must be one of ${VAULT_GAMES.join(', ')}`);
  for (const key of ['cardId', 'cardName', 'condition', 'quantity', 'cost']) {
    if (value[key] === undefined) issues.add(`${path}.${key}`, 'is required');
  }
  const fields = patchFields(issues, path, value, 1);

  let links: VaultLotLinkInput[] = [];
  if (value.links !== undefined) {
    if (!Array.isArray(value.links) || value.links.length > VAULT_LIMITS.linksPerLot) {
      issues.add(`${path}.links`, `must be a list of at most ${VAULT_LIMITS.linksPerLot} links`);
    } else {
      const seen = new Set<string>();
      links = [];
      value.links.forEach((entry, index) => {
        const parsed = link(issues, `${path}.links.${index}`, entry);
        if (!parsed) return;
        if (seen.has(parsed.linkId)) {
          issues.add(`${path}.links.${index}.linkId`, 'is used twice in this lot');
          return;
        }
        seen.add(parsed.linkId);
        links.push(parsed);
      });
    }
  }

  if (issues.list.length !== before || !fields || lotId === undefined || game === undefined) {
    return undefined;
  }
  return {
    lotId,
    game,
    cardId: fields.cardId as string,
    cardName: fields.cardName as string,
    variant: fields.variant ?? null,
    condition: fields.condition as string,
    quantity: fields.quantity as number,
    cost: fields.cost as CostBasis,
    acquisition: fields.acquisition ?? null,
    acquiredAt: fields.acquiredAt ?? null,
    notes: fields.notes ?? null,
    grade: fields.grade ?? null,
    card: fields.card ?? null,
    extra: fields.extra ?? null,
    links,
  };
}

function saleInput(issues: Issues, path: string, value: unknown): VaultLotSaleInput | undefined {
  if (!isRecord(value)) return issues.add(path, 'must be an object');
  const saleId = id(issues, `${path}.saleId`, value.saleId);
  const quantity = integer(issues, `${path}.quantity`, value.quantity, 1, VAULT_LIMITS.quantity);
  const unitPriceCents = cents(issues, `${path}.unitPriceCents`, value.unitPriceCents);
  const feesCents =
    value.feesCents === undefined ? 0 : cents(issues, `${path}.feesCents`, value.feesCents);
  const soldAt = date(issues, `${path}.soldAt`, value.soldAt);
  const notes =
    value.notes === undefined
      ? null
      : nullableText(issues, `${path}.notes`, value.notes, VAULT_LIMITS.notesLength);
  if (
    saleId === undefined ||
    quantity === undefined ||
    unitPriceCents === undefined ||
    feesCents === undefined ||
    soldAt === undefined ||
    notes === undefined
  ) {
    return undefined;
  }
  return { saleId, quantity, unitPriceCents, feesCents, soldAt, notes };
}

function operation(issues: Issues, path: string, value: unknown): VaultOperation | undefined {
  if (!isRecord(value)) return issues.add(path, 'must be an object');
  switch (value.type) {
    case 'lot.create': {
      const lot = lotInput(issues, `${path}.lot`, value.lot);
      return lot && { type: 'lot.create', lot };
    }
    case 'lot.update': {
      const lotId = id(issues, `${path}.lotId`, value.lotId);
      if (!isRecord(value.patch)) return issues.add(`${path}.patch`, 'must be an object');
      const patch = patchFields(issues, `${path}.patch`, value.patch, 0);
      if (patch && Object.keys(patch).length === 0) {
        return issues.add(`${path}.patch`, 'must change at least one field');
      }
      return lotId !== undefined && patch ? { type: 'lot.update', lotId, patch } : undefined;
    }
    case 'lot.delete': {
      const lotId = id(issues, `${path}.lotId`, value.lotId);
      const game = isVaultGame(value.game)
        ? value.game
        : issues.add(
            `${path}.game`,
            `is required: a deletion names its game (${VAULT_GAMES.join(' or ')})`
          );
      return lotId !== undefined && game ? { type: 'lot.delete', lotId, game } : undefined;
    }
    case 'lot.restore': {
      const lotId = id(issues, `${path}.lotId`, value.lotId);
      return lotId === undefined ? undefined : { type: 'lot.restore', lotId };
    }
    case 'lot.sell': {
      const lotId = id(issues, `${path}.lotId`, value.lotId);
      const sale = saleInput(issues, `${path}.sale`, value.sale);
      return lotId !== undefined && sale ? { type: 'lot.sell', lotId, sale } : undefined;
    }
    case 'sale.void': {
      const lotId = id(issues, `${path}.lotId`, value.lotId);
      const saleId = id(issues, `${path}.saleId`, value.saleId);
      return lotId !== undefined && saleId !== undefined
        ? { type: 'sale.void', lotId, saleId }
        : undefined;
    }
    case 'link.put': {
      const lotId = id(issues, `${path}.lotId`, value.lotId);
      const parsed = link(issues, `${path}.link`, value.link);
      return lotId !== undefined && parsed ? { type: 'link.put', lotId, link: parsed } : undefined;
    }
    case 'link.remove': {
      const lotId = id(issues, `${path}.lotId`, value.lotId);
      const linkId = id(issues, `${path}.linkId`, value.linkId);
      return lotId !== undefined && linkId !== undefined
        ? { type: 'link.remove', lotId, linkId }
        : undefined;
    }
    case 'mutation.undo': {
      const mutationId = id(issues, `${path}.mutationId`, value.mutationId);
      return mutationId === undefined ? undefined : { type: 'mutation.undo', mutationId };
    }
    default:
      return issues.add(`${path}.type`, 'is not a known operation');
  }
}

function mutation(issues: Issues, path: string, value: unknown): VaultMutation | undefined {
  if (!isRecord(value)) return issues.add(path, 'must be an object');
  const before = issues.list.length;
  const mutationId = id(issues, `${path}.mutationId`, value.mutationId);
  let deviceId = id(issues, `${path}.deviceId`, value.deviceId);
  if (deviceId !== undefined && deviceId.startsWith(VAULT_SERVER_DEVICE_PREFIX)) {
    deviceId = issues.add(
      `${path}.deviceId`,
      `must not start with "${VAULT_SERVER_DEVICE_PREFIX}"`
    );
  }
  const seq = integer(issues, `${path}.seq`, value.seq, 1, Number.MAX_SAFE_INTEGER);
  const baseVersion = integer(
    issues,
    `${path}.baseVersion`,
    value.baseVersion,
    0,
    Number.MAX_SAFE_INTEGER
  );
  let kind: VaultMutationKind | undefined;
  if (value.kind !== undefined) {
    if (
      typeof value.kind === 'string' &&
      (VAULT_CLIENT_MUTATION_KINDS as readonly string[]).includes(value.kind)
    ) {
      kind = value.kind as VaultMutationKind;
    } else {
      issues.add(`${path}.kind`, `must be one of ${VAULT_CLIENT_MUTATION_KINDS.join(', ')}`);
    }
  }
  const label =
    value.label === undefined || value.label === null
      ? null
      : text(issues, `${path}.label`, value.label, VAULT_LIMITS.labelLength, { allowEmpty: true });
  const clientTime =
    value.clientTime === undefined || value.clientTime === null
      ? null
      : date(issues, `${path}.clientTime`, value.clientTime);

  const ops: VaultOperation[] = [];
  if (!Array.isArray(value.ops) || value.ops.length === 0) {
    issues.add(`${path}.ops`, 'must list at least one operation');
  } else if (value.ops.length > VAULT_LIMITS.opsPerMutation) {
    issues.add(`${path}.ops`, `must list at most ${VAULT_LIMITS.opsPerMutation} operations`);
  } else {
    value.ops.forEach((entry, index) => {
      const parsed = operation(issues, `${path}.ops.${index}`, entry);
      if (parsed) ops.push(parsed);
    });
    if (ops.some((op) => op.type === 'mutation.undo') && value.ops.length !== 1) {
      issues.add(`${path}.ops`, 'mutation.undo must be the only operation in its mutation');
    }
  }

  if (
    issues.list.length !== before ||
    mutationId === undefined ||
    deviceId === undefined ||
    seq === undefined ||
    baseVersion === undefined
  ) {
    return undefined;
  }
  return {
    mutationId,
    deviceId,
    seq,
    baseVersion,
    ...(kind ? { kind } : {}),
    label: label ?? null,
    clientTime: clientTime ?? null,
    ops,
  };
}

/**
 * Validate a `POST /vault/mutations` body. The returned value is rebuilt from
 * the fields the contract defines, so callers use exactly what was checked.
 */
export function parseVaultMutationBatch(body: unknown): Parsed<VaultMutationBatchRequest> {
  const issues = new Issues();
  if (!isRecord(body)) {
    issues.add('', 'must be an object with a mutations list');
    return { ok: false, issues: issues.list };
  }
  let epoch: string | null = null;
  if (body.epoch !== undefined && body.epoch !== null) {
    epoch = id(issues, 'epoch', body.epoch) ?? null;
  }
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
    issues.add('dryRun', 'must be true or false');
  }
  const mutations: VaultMutation[] = [];
  if (!Array.isArray(body.mutations) || body.mutations.length === 0) {
    issues.add('mutations', 'must list at least one mutation');
  } else if (body.mutations.length > VAULT_LIMITS.mutationsPerBatch) {
    issues.add('mutations', `must list at most ${VAULT_LIMITS.mutationsPerBatch} mutations`);
  } else {
    const seen = new Set<string>();
    body.mutations.forEach((entry, index) => {
      const parsed = mutation(issues, `mutations.${index}`, entry);
      if (!parsed) return;
      if (seen.has(parsed.mutationId)) {
        issues.add(`mutations.${index}.mutationId`, 'appears twice in this request');
        return;
      }
      seen.add(parsed.mutationId);
      mutations.push(parsed);
    });
  }
  if (issues.list.length > 0) return { ok: false, issues: issues.list };
  return { ok: true, value: { epoch, dryRun: body.dryRun === true, mutations } };
}

/** Validate one lot as `lot.create` would. Used by importers before they build a mutation. */
export function parseVaultLotInput(value: unknown): Parsed<VaultLotInput> {
  const issues = new Issues();
  const lot = lotInput(issues, 'lot', value);
  return lot ? { ok: true, value: lot } : { ok: false, issues: issues.list };
}
