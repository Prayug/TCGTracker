import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ArrowLeftRight, Camera, Check, Images, RefreshCw, AlertTriangle } from 'lucide-react';
import {
  captureDeviceId,
  CaptureSession,
  CaptureSessionError,
  CaptureSide,
  completeCaptureSession,
  getCaptureSession,
  swapCaptureSides,
  uploadCaptureImage,
} from '../../../services/captureSessionApi';
import { compressImage } from '../../../utils/imageCompress';
import { assessClientQuality } from '../../grading/captureQuality';
import {
  actionForFailure,
  canSend,
  countdown,
  ENDED_COPY,
  EndedReason,
  nextSide,
} from '../phoneFlow';

type Screen =
  | { kind: 'connecting' }
  | { kind: 'capture' }
  | { kind: 'reconnect' }
  | { kind: 'ended'; reason: EndedReason }
  | { kind: 'done' };

type SideState = {
  preview: string | null;
  /** sent: on the server. pending: taken, not yet confirmed by the server. */
  status: 'empty' | 'pending' | 'sent';
  warning: string | null;
  refused: string | null;
};

const EMPTY_SIDE: SideState = { preview: null, status: 'empty', warning: null, refused: null };
const POLL_MS = 5000;

const sessionStore = (): Storage | null => {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
};

/**
 * The page a phone opens from the QR code. It can add photos to one session
 * and nothing else: it holds an upload token, never a read token.
 */
export function PhoneCapturePage() {
  const { sessionId = '' } = useParams<{ sessionId: string }>();
  const token = useRef(window.location.hash.replace(/^#/, ''));
  const device = useRef(captureDeviceId(sessionStore()));

  const [screen, setScreen] = useState<Screen>({ kind: 'connecting' });
  const [session, setSession] = useState<CaptureSession | null>(null);
  const [sides, setSides] = useState<Record<CaptureSide, SideState>>({
    front: EMPTY_SIDE,
    back: EMPTY_SIDE,
  });
  const [working, setWorking] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [target, setTarget] = useState<CaptureSide>('front');

  const cameraInput = useRef<HTMLInputElement>(null);
  const libraryInput = useRef<HTMLInputElement>(null);

  const applySession = useCallback((next: CaptureSession) => {
    setSession(next);
    setRemaining(Math.max(0, Math.round((next.expiresAt - next.serverTime) / 1000)));
    if (next.status === 'ready' || next.status === 'consumed') setScreen({ kind: 'done' });
  }, []);

  const fail = useCallback((error: unknown, side?: CaptureSide) => {
    const known =
      error instanceof CaptureSessionError
        ? error
        : new CaptureSessionError('unknown', 'That did not work. Try again.');
    const action = actionForFailure(known.code, known.message);
    if (action.kind === 'ended') setScreen({ kind: 'ended', reason: action.reason });
    else if (action.kind === 'reconnect') setScreen({ kind: 'reconnect' });
    else if (action.kind === 'retake' && side) {
      setSides((s) => ({
        ...s,
        [side]: { ...EMPTY_SIDE, refused: action.message },
      }));
    } else setNotice(action.message);
  }, []);

  /** Send every photo taken on this phone that the server has not confirmed. */
  const flushPending = useCallback(
    async (current: Record<CaptureSide, SideState>): Promise<boolean> => {
      for (const side of ['front', 'back'] as const) {
        const state = current[side];
        if (state.status !== 'pending' || !state.preview) continue;
        try {
          const next = await uploadCaptureImage(
            sessionId,
            token.current,
            device.current,
            side,
            state.preview
          );
          setSides((s) => ({ ...s, [side]: { ...s[side], status: 'sent' } }));
          applySession(next);
        } catch (error) {
          fail(error, side);
          return false;
        }
      }
      return true;
    },
    [sessionId, applySession, fail]
  );

  const connect = useCallback(async () => {
    if (!token.current) {
      setScreen({ kind: 'ended', reason: 'no-link' });
      return;
    }
    setScreen({ kind: 'connecting' });
    try {
      const next = await getCaptureSession(sessionId, token.current);
      setScreen({ kind: 'capture' });
      applySession(next);
      setTarget(nextSide(next) ?? next.sides[0]);
    } catch (error) {
      fail(error);
    }
  }, [sessionId, applySession, fail]);

  useEffect(() => {
    void connect();
  }, [connect]);

  // Notice the desktop closing the session, or the code running out.
  useEffect(() => {
    if (screen.kind !== 'capture') return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      getCaptureSession(sessionId, token.current).then(applySession, (error) => {
        // A missed poll is not worth interrupting someone mid-photo.
        if (error instanceof CaptureSessionError && error.ended) fail(error);
      });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [screen.kind, sessionId, applySession, fail]);

  useEffect(() => {
    if (screen.kind !== 'capture') return undefined;
    const timer = window.setInterval(() => {
      setRemaining((s) => {
        if (s == null) return s;
        if (s <= 1) setScreen({ kind: 'ended', reason: 'expired' });
        return Math.max(0, s - 1);
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [screen.kind]);

  const addPhoto = async (side: CaptureSide, file: File) => {
    setNotice(null);
    setWorking(`Preparing the ${side}`);
    try {
      const { dataUrl } = await compressImage(file, { maxSide: 2000, quality: 0.88 });
      const warning = await assessClientQuality(dataUrl).catch(() => null);
      const next: Record<CaptureSide, SideState> = {
        ...sides,
        [side]: { preview: dataUrl, status: 'pending', warning, refused: null },
      };
      setSides(next);
      setWorking(`Sending the ${side}`);
      await flushPending(next);
    } catch (error) {
      setSides((s) => ({
        ...s,
        [side]: {
          ...EMPTY_SIDE,
          refused:
            error instanceof Error && error.message
              ? error.message
              : 'This file could not be read as a photo.',
        },
      }));
    } finally {
      setWorking(null);
    }
  };

  const reconnect = async () => {
    setWorking('Reconnecting');
    try {
      const next = await getCaptureSession(sessionId, token.current);
      setScreen({ kind: 'capture' });
      applySession(next);
      await flushPending(sides);
    } catch (error) {
      fail(error);
    } finally {
      setWorking(null);
    }
  };

  const swap = async () => {
    setWorking('Swapping');
    try {
      applySession(await swapCaptureSides(sessionId, token.current));
      setSides((s) => ({ front: s.back, back: s.front }));
    } catch (error) {
      fail(error);
    } finally {
      setWorking(null);
    }
  };

  const send = async () => {
    setWorking('Sending to your computer');
    try {
      applySession(await completeCaptureSession(sessionId, token.current));
      setScreen({ kind: 'done' });
    } catch (error) {
      fail(error);
    } finally {
      setWorking(null);
    }
  };

  const choose = (side: CaptureSide, from: 'camera' | 'library') => {
    setTarget(side);
    (from === 'camera' ? cameraInput : libraryInput).current?.click();
  };

  const onPicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void addPhoto(target, file);
  };

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col px-4 pb-8 pt-6">
      <header className="mb-5">
        <p className="text-[13px] text-ink-muted">TCGTracker</p>
        <h1 className="text-[20px] font-semibold text-ink-primary">
          {session?.purpose === 'grade'
            ? 'Photograph the card for an estimate'
            : 'Photograph the card'}
        </h1>
      </header>

      {screen.kind === 'connecting' && (
        <p className="text-[14px] text-ink-secondary" role="status">
          Connecting to your computer.
        </p>
      )}

      {screen.kind === 'ended' && (
        <section role="alert" data-phone-screen={`ended-${screen.reason}`}>
          <h2 className="text-[16px] font-semibold text-ink-primary">
            {ENDED_COPY[screen.reason].title}
          </h2>
          <p className="mt-1 text-[14px] text-ink-secondary">{ENDED_COPY[screen.reason].body}</p>
        </section>
      )}

      {screen.kind === 'reconnect' && (
        <section role="alert" data-phone-screen="reconnect">
          <h2 className="text-[16px] font-semibold text-ink-primary">Connection lost</h2>
          <p className="mt-1 text-[14px] text-ink-secondary">
            Photos you have taken are still on this phone. Check that the phone is online
            {window.location.hostname.match(/^(\d+\.){3}\d+$/)
              ? ' and on the same Wi-Fi as your computer'
              : ''}
            , then reconnect. Nothing is sent twice.
          </p>
          <button
            type="button"
            onClick={() => void reconnect()}
            disabled={working != null}
            className="btn-primary mt-4 w-full"
          >
            <RefreshCw className="h-4 w-4" aria-hidden />
            {working ?? 'Reconnect'}
          </button>
        </section>
      )}

      {screen.kind === 'done' && (
        <section role="status" data-phone-screen="done">
          <h2 className="flex items-center gap-2 text-[16px] font-semibold text-ink-primary">
            <Check className="h-4 w-4 text-gain" aria-hidden />
            Sent to your computer
          </h2>
          <p className="mt-1 text-[14px] text-ink-secondary">
            Carry on there. The photos are deleted from the server once your computer has them. You
            can close this page.
          </p>
        </section>
      )}

      {screen.kind === 'capture' && session && (
        <section data-phone-screen="capture">
          <p className="mb-4 text-[13.5px] text-ink-secondary">
            Card out of its sleeve, on a plain dark surface, filling the frame, phone held straight
            above.
          </p>

          <div className={`grid gap-3 ${session.sides.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
            {session.sides.map((side) => {
              const state = sides[side];
              const onServer = side === 'front' ? session.hasFront : session.hasBack;
              return (
                <div key={side} className="min-w-0">
                  <h2 className="mb-1.5 text-h3 text-ink-primary">
                    {side === 'front' ? 'Front' : 'Back'}
                  </h2>
                  {state.preview ? (
                    <img
                      src={state.preview}
                      alt={`${side} of the card`}
                      className="block max-h-64 w-full rounded-md border border-border-subtle bg-surface-inset object-contain"
                    />
                  ) : (
                    <div
                      className="flex items-center justify-center rounded-md border border-dashed border-border-strong bg-surface-inset text-meta text-ink-muted"
                      style={{ aspectRatio: '63 / 88' }}
                    >
                      {onServer ? 'Sent earlier' : 'Not taken yet'}
                    </div>
                  )}
                  <div className="mt-1.5 min-h-[18px] text-meta">
                    {state.refused ? (
                      <p className="text-ink-primary" role="alert">
                        {state.refused}
                      </p>
                    ) : state.status === 'pending' ? (
                      <p className="text-ink-muted">Not sent yet</p>
                    ) : state.warning ? (
                      <p className="flex items-start gap-1 text-ink-secondary">
                        <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-warn" aria-hidden />
                        {state.warning}
                      </p>
                    ) : onServer ? (
                      <p className="flex items-center gap-1 text-ink-muted">
                        <Check className="h-3 w-3 text-gain" aria-hidden />
                        Sent
                      </p>
                    ) : null}
                  </div>
                  <div className="mt-1.5 grid gap-1.5">
                    <button
                      type="button"
                      onClick={() => choose(side, 'camera')}
                      disabled={working != null}
                      className={onServer || state.preview ? 'btn-secondary' : 'btn-primary'}
                    >
                      <Camera className="h-4 w-4" aria-hidden />
                      {onServer || state.preview ? 'Retake' : 'Take photo'}
                    </button>
                    <button
                      type="button"
                      onClick={() => choose(side, 'library')}
                      disabled={working != null}
                      className="btn-ghost h-11 sm:h-9"
                    >
                      <Images className="h-4 w-4" aria-hidden />
                      From library
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <p className="mt-3 text-meta text-ink-muted">
            If the camera does not open, the browser is blocked from using it. Choose “From library”
            instead, or allow the camera for this site in your phone’s settings.
          </p>

          {notice && (
            <p
              className="mt-3 border-l-2 border-warn py-1 pl-3 text-[13px] text-ink-primary"
              role="alert"
            >
              {notice}
            </p>
          )}

          {session.sides.length > 1 && (
            <div className="mt-5 grid gap-2">
              {session.hasFront && session.hasBack && (
                <button
                  type="button"
                  onClick={() => void swap()}
                  disabled={working != null}
                  className="btn-secondary h-11 sm:h-9"
                >
                  <ArrowLeftRight className="h-4 w-4" aria-hidden />
                  Swap front and back
                </button>
              )}
              <button
                type="button"
                onClick={() => void send()}
                disabled={working != null || !canSend(session)}
                className="btn-primary h-11 sm:h-9"
              >
                {working ??
                  (nextSide(session) == null
                    ? 'Send both to your computer'
                    : canSend(session)
                      ? `Send the ${session.sides[0]} only`
                      : `Take the ${session.sides[0]} first`)}
              </button>
            </div>
          )}

          {session.sides.length === 1 && working && (
            <p className="mt-4 text-[13.5px] text-ink-secondary" role="status">
              {working}
            </p>
          )}

          {remaining != null && (
            <p className="mt-4 text-meta text-ink-muted">
              Code good for {countdown(remaining)}. Photos are deleted when it runs out.
            </p>
          )}
        </section>
      )}

      <input
        ref={cameraInput}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        aria-label="Take a photo"
        onChange={onPicked}
      />
      <input
        ref={libraryInput}
        type="file"
        accept="image/*"
        className="hidden"
        aria-label="Choose a photo"
        onChange={onPicked}
      />
    </div>
  );
}
