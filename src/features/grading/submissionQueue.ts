const QUEUE_KEY = 'tcg_psa_submission_queue';

export type SubmissionQueueItem = {
  id: string;
  gradingId: string;
  cardId: string;
  cardName: string;
  imageUrl?: string;
  action: 'submit' | 'consider';
  psaRangeLabel: string;
  expectedUpside: number | null;
  addedAt: string;
  /** The photo estimate when the card was queued. Frozen: later edits never touch it. */
  predicted?: { low: number; high: number } | null;
  /** Opt-in: the grade that came back, recorded by the collector. */
  returned?: { grade: number; cert: string | null; recordedAt: string } | null;
};

export type ReturnedComparison =
  | { status: 'inside'; grade: number }
  | { status: 'above' | 'below'; grade: number; by: number }
  | { status: 'no-prediction'; grade: number };

function read(): SubmissionQueueItem[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? (JSON.parse(raw) as SubmissionQueueItem[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function write(items: SubmissionQueueItem[]): SubmissionQueueItem[] {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(items.slice(0, 50)));
  } catch {
    // quota
  }
  return items;
}

export function loadSubmissionQueue(): SubmissionQueueItem[] {
  return read();
}

export function addToSubmissionQueue(
  item: Omit<SubmissionQueueItem, 'id' | 'addedAt' | 'returned'>,
  now: Date = new Date()
): SubmissionQueueItem[] {
  const current = read().filter((row) => row.gradingId !== item.gradingId);
  const next: SubmissionQueueItem = {
    ...item,
    predicted: item.predicted ? { low: item.predicted.low, high: item.predicted.high } : null,
    returned: null,
    id: `${item.gradingId}-${now.getTime()}`,
    addedAt: now.toISOString(),
  };
  return write([next, ...current]);
}

const PSA_GRADES = new Set([1, 1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

/**
 * Record the grade a card came back with. Only `returned` changes; the
 * prediction made before submission stays exactly as it was queued.
 */
export function recordReturnedGrade(
  id: string,
  grade: number,
  cert: string | null,
  now: Date = new Date()
): SubmissionQueueItem[] {
  if (!PSA_GRADES.has(grade)) throw new RangeError('Not a PSA grade.');
  const cleanCert = cert?.trim().replace(/\s+/g, '').slice(0, 20) || null;
  return write(
    read().map((row) =>
      row.id === id
        ? { ...row, returned: { grade, cert: cleanCert, recordedAt: now.toISOString() } }
        : row
    )
  );
}

export function compareReturned(item: SubmissionQueueItem): ReturnedComparison | null {
  const grade = item.returned?.grade;
  if (grade == null) return null;
  const p = item.predicted;
  if (!p) return { status: 'no-prediction', grade };
  if (grade >= p.low && grade <= p.high) return { status: 'inside', grade };
  return grade > p.high
    ? { status: 'above', grade, by: grade - p.high }
    : { status: 'below', grade, by: p.low - grade };
}

export function removeFromSubmissionQueue(id: string): SubmissionQueueItem[] {
  return write(read().filter((row) => row.id !== id));
}

export function isInSubmissionQueue(gradingId: string): boolean {
  return read().some((row) => row.gradingId === gradingId);
}
