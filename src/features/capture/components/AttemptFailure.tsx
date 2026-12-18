import type { VisionRequestError } from '../../../services/gradingService';
import { RECOVERY_COPY, RecoveryOption } from '../recovery';

/**
 * A failed identify or grade attempt, with the one thing to do next. Photo
 * problems are shown on the photo itself, so they are not repeated here.
 */
export function AttemptFailure({
  error,
  options,
  stillRunning,
  onResume,
  onCheck,
  onSendAgain,
  extra,
}: {
  error: VisionRequestError;
  options: RecoveryOption[];
  stillRunning: boolean;
  onResume: () => void;
  onCheck: () => void;
  onSendAgain: () => void;
  extra?: React.ReactNode;
}) {
  const option = options[0];
  const handler =
    option === 'resume'
      ? onResume
      : option === 'check'
        ? onCheck
        : option === 'send-again'
          ? onSendAgain
          : null;

  return (
    <div
      role="alert"
      data-attempt-failure={error.code}
      className="border-l-2 border-warn py-1.5 pl-3"
    >
      <p className="text-[13.5px] font-medium text-ink-primary">
        {stillRunning ? 'Still working on it.' : error.message}
      </p>
      {option && option !== 'retake' ? (
        <p className="mt-0.5 text-meta text-ink-muted">{RECOVERY_COPY[option].note}</p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {option && handler ? (
          <button type="button" onClick={handler} className="btn-secondary h-11 sm:h-8">
            {stillRunning ? 'Check again' : RECOVERY_COPY[option].label}
          </button>
        ) : null}
        {extra}
      </div>
    </div>
  );
}
