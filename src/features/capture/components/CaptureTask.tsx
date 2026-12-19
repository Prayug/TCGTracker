import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, Check, Smartphone, AlertTriangle } from 'lucide-react';
import type { VisionGame } from '../../../services/cardScannerApi';
import type { CaptureCorrection } from '../../../types/grading';
import { compressImage } from '../../../utils/imageCompress';
import { assessClientQuality } from '../../grading/captureQuality';
import { PhoneCaptureQr } from './PhoneCaptureQr';

type Side = 'front' | 'back';

type LocalCheck =
  | { state: 'checking' }
  | { state: 'ok' }
  | { state: 'warn'; message: string }
  | { state: 'unchecked' };

interface CaptureTaskProps {
  /** What the photos are for: decides the smallest usable photo and the wording. */
  purpose: 'scan' | 'grade';
  game: VisionGame;
  front: string | null;
  back: string | null;
  onPhoto: (side: Side, photo: string | null) => void;
  onSwap: () => void;
  /** Phone capture is available right now. */
  phoneCapture: boolean;
  busy?: boolean;
  /** One correction from the server, drawn on the photo it applies to. */
  correction?: CaptureCorrection | null;
  /** The page's own actions (identify, estimate) sit under the two photos. */
  children?: React.ReactNode;
}

const MIN_SHORT_SIDE: Record<CaptureTaskProps['purpose'], number> = { scan: 320, grade: 600 };

const HINT: Record<Side, string> = {
  front: 'Out of its sleeve, on a plain dark surface, filling the frame, camera straight above.',
  back: 'Same distance and light as the front. Tilt slightly if you see a bright spot.',
};

/** Read image dimensions from a data URL without keeping the element around. */
function photoSize(src: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function checkLocally(src: string, minShortSide: number): Promise<LocalCheck> {
  const size = await photoSize(src);
  if (!size) return { state: 'warn', message: 'This photo could not be read. Add it again.' };
  if (Math.min(size.width, size.height) < minShortSide) {
    return {
      state: 'warn',
      message: `This photo is ${size.width} by ${size.height} pixels. It needs at least ${minShortSide} on the short side.`,
    };
  }
  try {
    const problem = await assessClientQuality(src);
    return problem ? { state: 'warn', message: problem } : { state: 'ok' };
  } catch {
    return { state: 'unchecked' };
  }
}

/**
 * The front and back of one card. The scanner and the grading page both use
 * this, so a photo taken for one is ready for the other. There is one way in:
 * add a photo to a side. On a phone that offers the camera; on a computer it
 * opens a file, accepts a drop, or hands off to a phone.
 */
export function CaptureTask({
  purpose,
  game,
  front,
  back,
  onPhoto,
  onSwap,
  phoneCapture,
  busy = false,
  correction = null,
  children,
}: CaptureTaskProps) {
  const [checks, setChecks] = useState<Record<Side, LocalCheck>>({
    front: { state: 'unchecked' },
    back: { state: 'unchecked' },
  });
  const [problem, setProblem] = useState<{ side: Side; message: string } | null>(null);
  const [reading, setReading] = useState<Side | null>(null);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const minShortSide = MIN_SHORT_SIDE[purpose];

  useEffect(() => {
    let cancelled = false;
    const run = async (side: Side, src: string | null) => {
      if (!src) {
        setChecks((c) => ({ ...c, [side]: { state: 'unchecked' } }));
        return;
      }
      setChecks((c) => ({ ...c, [side]: { state: 'checking' } }));
      const result = await checkLocally(src, minShortSide);
      if (!cancelled) setChecks((c) => ({ ...c, [side]: result }));
    };
    void run('front', front);
    void run('back', back);
    return () => {
      cancelled = true;
    };
  }, [front, back, minShortSide]);

  const accept = useCallback(
    async (side: Side, file: Blob | string) => {
      setProblem(null);
      setReading(side);
      try {
        const { dataUrl } = await compressImage(file, { maxSide: 2000, quality: 0.9 });
        const other = side === 'front' ? back : front;
        if (other && other === dataUrl) {
          setProblem({
            side,
            message: `That is the same photo as the ${side === 'front' ? 'back' : 'front'}. Photograph the other side of the card.`,
          });
          return;
        }
        onPhoto(side, dataUrl);
      } catch (error) {
        setProblem({
          side,
          message:
            error instanceof Error && error.message
              ? error.message
              : 'This file could not be read as a photo.',
        });
      } finally {
        setReading(null);
      }
    },
    [front, back, onPhoto]
  );

  const fromPhone = useCallback(
    (images: { front: string | null; back: string | null }) => {
      setPhoneOpen(false);
      void (async () => {
        if (images.front) await accept('front', images.front);
        if (images.back) await accept('back', images.back);
      })();
    },
    [accept]
  );

  const missing: Side[] = (['front', 'back'] as const).filter((side) =>
    side === 'front' ? !front : !back
  );
  const phoneSides: Side[] = missing.length > 0 ? missing : ['front', 'back'];

  return (
    <div data-capture-task={purpose}>
      <div className="grid grid-cols-2 gap-3 sm:gap-5">
        {(['front', 'back'] as const).map((side) => (
          <PhotoSlot
            key={side}
            side={side}
            photo={side === 'front' ? front : back}
            optional={side === 'back' && purpose === 'scan'}
            check={checks[side]}
            reading={reading === side}
            disabled={busy}
            problem={problem?.side === side ? problem.message : null}
            correction={correction?.side === side ? correction : null}
            onFile={(file) => void accept(side, file)}
            onRemove={() => {
              setProblem(null);
              onPhoto(side, null);
            }}
          />
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {front && back && (
          <button type="button" onClick={onSwap} disabled={busy} className="btn-ghost h-11 sm:h-8">
            <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden />
            Swap front and back
          </button>
        )}
        {phoneCapture && !phoneOpen && (
          <button
            type="button"
            onClick={() => setPhoneOpen(true)}
            disabled={busy}
            className="btn-ghost h-11 sm:h-8"
          >
            <Smartphone className="h-3.5 w-3.5" aria-hidden />
            Use your phone’s camera
          </button>
        )}
      </div>

      {phoneOpen && (
        <div className="mt-3">
          <PhoneCaptureQr
            purpose={purpose}
            sides={phoneSides}
            game={game}
            onImages={fromPhone}
            onClose={() => setPhoneOpen(false)}
          />
        </div>
      )}

      {children ? <div className="mt-4">{children}</div> : null}
    </div>
  );
}

function PhotoSlot({
  side,
  photo,
  optional,
  check,
  reading,
  disabled,
  problem,
  correction,
  onFile,
  onRemove,
}: {
  side: Side;
  photo: string | null;
  optional: boolean;
  check: LocalCheck;
  reading: boolean;
  disabled: boolean;
  problem: string | null;
  correction: CaptureCorrection | null;
  onFile: (file: File) => void;
  onRemove: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const label = side === 'front' ? 'Front' : 'Back';
  const pick = () => input.current?.click();

  return (
    <div
      className="min-w-0"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const file = e.dataTransfer.files[0];
        if (file && !disabled) onFile(file);
      }}
    >
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <h3 className="text-h3 text-ink-primary">{label}</h3>
        {optional && !photo ? <span className="text-meta text-ink-muted">Optional</span> : null}
      </div>

      {photo ? (
        <div className="relative overflow-hidden rounded-md border border-border-subtle bg-surface-inset">
          <img
            src={photo}
            alt={`${label} of the card`}
            className="block max-h-[420px] w-full object-contain"
          />
          {correction?.region && correction.regionSpace !== 'rectified' ? (
            <span
              aria-hidden
              className="pointer-events-none absolute border-2 border-warn"
              style={{
                left: `${correction.region.x * 100}%`,
                top: `${correction.region.y * 100}%`,
                width: `${correction.region.width * 100}%`,
                height: `${correction.region.height * 100}%`,
              }}
            />
          ) : null}
        </div>
      ) : (
        <button
          type="button"
          onClick={pick}
          disabled={disabled || reading}
          className={`flex w-full flex-col items-center justify-center rounded-md border border-dashed px-3 py-6 text-center transition-colors sm:py-8 ${
            dragging
              ? 'border-accent bg-accent-muted'
              : 'border-border-strong bg-surface-inset hover:border-accent'
          }`}
        >
          <span
            aria-hidden
            className="mb-3 block w-14 rounded-[5px] border border-border-strong bg-surface-base sm:w-16"
            style={{ aspectRatio: '63 / 88' }}
          />
          <span className="text-[13.5px] font-medium text-ink-primary">
            {reading ? 'Reading the photo' : `Add the ${side}`}
          </span>
          <span className="mt-1 hidden max-w-[32ch] text-meta text-ink-muted sm:block">
            {HINT[side]}
          </span>
        </button>
      )}

      <input
        ref={input}
        type="file"
        accept="image/*"
        className="hidden"
        aria-label={`${label} photo`}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onFile(file);
          e.target.value = '';
        }}
      />

      <div className="mt-1.5 min-h-[20px] text-meta">
        {correction ? (
          <p className="flex items-start gap-1.5 text-ink-primary" role="alert">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden />
            {correction.message}
          </p>
        ) : problem ? (
          <p className="flex items-start gap-1.5 text-ink-primary" role="alert">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden />
            {problem}
          </p>
        ) : photo && check.state === 'warn' ? (
          <p className="flex items-start gap-1.5 text-ink-secondary">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden />
            {check.message}
          </p>
        ) : photo && check.state === 'ok' ? (
          <p className="flex items-center gap-1.5 text-ink-muted">
            <Check className="h-3.5 w-3.5 text-gain" aria-hidden />
            Sharp and evenly lit
          </p>
        ) : photo && check.state === 'checking' ? (
          <p className="text-ink-muted">Checking the photo</p>
        ) : null}
      </div>

      {photo ? (
        <div className="mt-1 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={pick}
            disabled={disabled}
            className="btn-secondary h-11 sm:h-8"
          >
            Retake
          </button>
          <button
            type="button"
            onClick={onRemove}
            disabled={disabled}
            className="btn-ghost h-11 sm:h-8"
          >
            Remove
          </button>
        </div>
      ) : null}
    </div>
  );
}
