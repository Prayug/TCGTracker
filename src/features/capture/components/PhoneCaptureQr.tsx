import { useCallback, useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { X } from 'lucide-react';
import {
  buildCaptureUrl,
  cancelCaptureSession,
  CaptureSession,
  CaptureSessionError,
  CaptureSide,
  CapturePurpose,
  collectCaptureSession,
  createCaptureSession,
  CreatedCaptureSession,
  getCaptureSession,
  revokeCaptureLink,
} from '../../../services/captureSessionApi';

interface PhoneCaptureQrProps {
  purpose: CapturePurpose;
  /** Which sides the phone is asked for. */
  sides: CaptureSide[];
  game: 'pokemon' | 'onepiece';
  onImages: (images: { front: string | null; back: string | null }) => void;
  onClose: () => void;
}

type Phase =
  | { kind: 'starting' }
  | { kind: 'open'; session: CreatedCaptureSession; url: string; reachable: boolean }
  | { kind: 'ended'; reason: 'expired' | 'failed'; message: string };

const POLL_MS = 1500;

function progressLabel(session: CaptureSession, wanted: CaptureSide[]): string {
  if (session.status === 'ready') return 'Photos are in. Bringing them over.';
  if (!session.claimed) return 'Waiting for your phone to open the link.';
  const missing = wanted.filter((side) =>
    side === 'front' ? !session.hasFront : !session.hasBack
  );
  if (missing.length === 0) return 'Both sides are in. Tap Send on your phone.';
  return `Phone connected. Waiting for the ${missing.join(' and ')}.`;
}

function clock(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Desktop side of phone capture: shows a code, waits for the phone, then
 * collects the photos. Closing it ends the session and deletes anything
 * uploaded through it.
 */
export function PhoneCaptureQr({ purpose, sides, game, onImages, onClose }: PhoneCaptureQrProps) {
  const [phase, setPhase] = useState<Phase>({ kind: 'starting' });
  const [progress, setProgress] = useState<CaptureSession | null>(null);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [offline, setOffline] = useState(false);
  const live = useRef<{ id: string; readToken: string } | null>(null);
  const delivered = useRef(false);
  const sidesKey = sides.join(',');

  const open = useCallback(async () => {
    setPhase({ kind: 'starting' });
    setProgress(null);
    try {
      const session = await createCaptureSession({
        purpose,
        sides: sidesKey.split(',') as CaptureSide[],
        game,
      });
      live.current = { id: session.id, readToken: session.readToken };
      const link = buildCaptureUrl(session.capturePath, window.location, session.lanHosts);
      setRemaining(session.ttlSeconds);
      setPhase({ kind: 'open', session, ...link });
    } catch (error) {
      setPhase({
        kind: 'ended',
        reason: 'failed',
        message:
          error instanceof CaptureSessionError && error.code !== 'network'
            ? error.message
            : 'Phone capture could not start. Add the photos from this device instead.',
      });
    }
  }, [purpose, sidesKey, game]);

  useEffect(() => {
    void open();
    return () => {
      // Leaving the panel deletes the session and anything the phone uploaded.
      const current = live.current;
      live.current = null;
      if (current && !delivered.current) void cancelCaptureSession(current.id, current.readToken);
    };
  }, [open]);

  const sessionId = phase.kind === 'open' ? phase.session.id : null;
  const readToken = phase.kind === 'open' ? phase.session.readToken : null;

  useEffect(() => {
    if (!sessionId || !readToken) return undefined;
    let stopped = false;

    const tick = async () => {
      try {
        const session = await getCaptureSession(sessionId, readToken);
        if (stopped) return;
        setOffline(false);
        setProgress(session);
        setRemaining(Math.max(0, Math.round((session.expiresAt - session.serverTime) / 1000)));
        if (session.status === 'ready' && !delivered.current) {
          const collected = await collectCaptureSession(sessionId, readToken);
          if (stopped) return;
          delivered.current = true;
          onImages({ front: collected.frontImage, back: collected.backImage });
        }
      } catch (error) {
        if (stopped) return;
        if (error instanceof CaptureSessionError && error.ended) {
          live.current = null;
          setPhase({
            kind: 'ended',
            reason: 'expired',
            message: 'This code ran out and its photos were deleted. Start a new one.',
          });
        } else {
          // A dropped poll is not the end of the session: keep the code up.
          setOffline(true);
        }
      }
    };

    void tick();
    const timer = window.setInterval(() => void tick(), POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [sessionId, readToken, onImages]);

  useEffect(() => {
    if (phase.kind !== 'open') return undefined;
    const timer = window.setInterval(
      () => setRemaining((s) => (s == null ? s : Math.max(0, s - 1))),
      1000
    );
    return () => window.clearInterval(timer);
  }, [phase.kind]);

  const newCode = async () => {
    if (phase.kind !== 'open') return void open();
    try {
      const next = await revokeCaptureLink(phase.session.id, phase.session.readToken);
      const link = buildCaptureUrl(next.capturePath, window.location, phase.session.lanHosts);
      setProgress(next);
      setPhase({
        kind: 'open',
        session: { ...phase.session, ...next, capturePath: next.capturePath },
        ...link,
      });
    } catch {
      void open();
    }
  };

  const wanted = sidesKey.split(',') as CaptureSide[];

  return (
    <div className="rounded-lg border border-border-default bg-surface-raised p-4 sm:p-5">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-semibold text-ink-primary">Use your phone’s camera</h3>
          <p className="mt-0.5 text-[13px] text-ink-secondary">
            Scan the code, photograph the {wanted.join(' and ')}, and the{' '}
            {wanted.length > 1 ? 'photos appear' : 'photo appears'} here.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="btn-ghost h-11 min-w-11 justify-center px-2 sm:h-8 sm:min-w-0"
          aria-label="Close"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>

      {phase.kind === 'starting' && (
        <p className="text-[13px] text-ink-muted" role="status">
          Getting a code.
        </p>
      )}

      {phase.kind === 'ended' && (
        <div role="alert" className="border-l-2 border-warn py-1 pl-3">
          <p className="text-[13.5px] text-ink-primary">{phase.message}</p>
          <button
            type="button"
            onClick={() => void open()}
            className="btn-secondary mt-2 h-11 sm:h-8"
          >
            New code
          </button>
        </div>
      )}

      {phase.kind === 'open' && (
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          {phase.reachable ? (
            <div className="self-center rounded-md bg-white p-3 sm:self-start">
              <QRCodeSVG value={phase.url} size={168} level="M" includeMargin={false} />
            </div>
          ) : null}
          <div className="min-w-0 flex-1 space-y-2 text-[13px]">
            {phase.reachable ? (
              <>
                <p className="text-ink-primary" role="status" aria-live="polite">
                  {progress
                    ? progressLabel(progress, wanted)
                    : 'Waiting for your phone to open the link.'}
                </p>
                {offline && (
                  <p className="text-ink-muted">
                    Connection dropped. Still waiting; nothing was lost.
                  </p>
                )}
                <p className="text-meta text-ink-muted">
                  {remaining != null ? `Code good for ${clock(remaining)}. ` : ''}
                  Photos are deleted from the server as soon as they arrive here, or when the code
                  runs out.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void newCode()}
                    className="btn-secondary h-11 sm:h-8"
                  >
                    New code
                  </button>
                </div>
                <p className="text-meta text-ink-muted">
                  A new code cancels this one and deletes anything sent with it.
                </p>
              </>
            ) : (
              <div className="border-l-2 border-border-strong py-1 pl-3">
                <p className="text-ink-primary">A phone cannot reach this address.</p>
                <p className="mt-0.5 text-ink-muted">
                  This page is open on “{window.location.hostname}”, which on a phone means the
                  phone itself. Open the app by this computer’s network address instead, or add the
                  photos from this device.
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
