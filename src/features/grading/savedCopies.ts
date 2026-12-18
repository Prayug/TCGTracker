/**
 * Which estimates have already been saved to the vault from the grading page,
 * so one photographed copy becomes exactly one vault lot: once saved, the save
 * action turns into a plain "in your vault" note, across reloads.
 */
const KEY = 'tcg_grade_saved_to_vault_v1';
const MAX = 500;

type Store = Pick<Storage, 'getItem' | 'setItem'>;

function store(): Store | null {
  return typeof localStorage === 'undefined' ? null : localStorage;
}

function read(storage: Store | null): string[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function isSavedToVault(
  reportId: string | null | undefined,
  storage: Store | null = store()
): boolean {
  return reportId != null && read(storage).includes(reportId);
}

export function markSavedToVault(
  reportId: string | null | undefined,
  storage: Store | null = store()
): void {
  if (reportId == null || !storage) return;
  const ids = read(storage).filter((id) => id !== reportId);
  ids.push(reportId);
  try {
    storage.setItem(KEY, JSON.stringify(ids.slice(-MAX)));
  } catch {
    // Storage full or blocked: the page still knows for this visit.
  }
}
