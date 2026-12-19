import { useCallback, useRef, useState } from 'react';
import { newOperationId, toVisionError, VisionRequestError } from '../../services/gradingService';
import { Recovery, RecoveryOption, recoveryOptions } from './recovery';

export type AttemptState<T> =
  | { phase: 'idle' }
  | { phase: 'running'; operationId: string; uploading: boolean }
  | { phase: 'done'; operationId: string; value: T }
  | {
      phase: 'failed';
      operationId: string;
      error: VisionRequestError;
      options: RecoveryOption[];
      /** Set after a check found it still running. */
      stillRunning: boolean;
    };

/**
 * One identify or grade attempt and its recovery. The operation id is made
 * once per attempt and reused for every retry of it, so the server can tell a
 * repeat from a new request.
 */
export function useVisionAttempt<T>(handlers: {
  send: (operationId: string) => Promise<T>;
  resume: (operationId: string) => Promise<T>;
  recover: (operationId: string) => Promise<Recovery<T>>;
  onDone?: (value: T) => void;
}) {
  const [state, setState] = useState<AttemptState<T>>({ phase: 'idle' });
  const ticket = useRef(0);
  const live = useRef(handlers);
  live.current = handlers;

  const settle = useCallback((mine: number, operationId: string, work: Promise<T>) => {
    work.then(
      (value) => {
        if (mine !== ticket.current) return;
        setState({ phase: 'done', operationId, value });
        live.current.onDone?.(value);
      },
      (raw) => {
        if (mine !== ticket.current) return;
        const error = toVisionError(raw, operationId);
        setState({
          phase: 'failed',
          operationId,
          error,
          options: recoveryOptions(error),
          stillRunning: false,
        });
      }
    );
  }, []);

  /** A new attempt: new photos or a new request get a new operation id. */
  const start = useCallback(() => {
    const mine = (ticket.current += 1);
    const operationId = newOperationId();
    setState({ phase: 'running', operationId, uploading: true });
    settle(mine, operationId, live.current.send(operationId));
  }, [settle]);

  /** Upload the same request again under the same id. Only on an explicit click. */
  const sendAgain = useCallback(() => {
    if (state.phase !== 'failed') return;
    const mine = (ticket.current += 1);
    setState({ phase: 'running', operationId: state.operationId, uploading: true });
    settle(mine, state.operationId, live.current.send(state.operationId));
  }, [state, settle]);

  const resume = useCallback(() => {
    if (state.phase !== 'failed') return;
    const mine = (ticket.current += 1);
    setState({ phase: 'running', operationId: state.operationId, uploading: false });
    settle(mine, state.operationId, live.current.resume(state.operationId));
  }, [state, settle]);

  const check = useCallback(() => {
    if (state.phase !== 'failed') return;
    const mine = (ticket.current += 1);
    const failed = state;
    setState({ phase: 'running', operationId: failed.operationId, uploading: false });
    void live.current.recover(failed.operationId).then((found) => {
      if (mine !== ticket.current) return;
      switch (found.outcome) {
        case 'done':
          setState({ phase: 'done', operationId: failed.operationId, value: found.value });
          live.current.onDone?.(found.value);
          return;
        case 'failed':
          setState({
            ...failed,
            error: found.error,
            options: recoveryOptions(found.error),
            stillRunning: false,
          });
          return;
        case 'resumable':
          setState({ ...failed, error: found.error, options: ['resume'], stillRunning: false });
          return;
        case 'running':
          setState({ ...failed, options: ['check'], stillRunning: true });
          return;
        case 'not-received':
          setState({ ...failed, options: ['send-again'], stillRunning: false });
          return;
        default:
          setState({ ...failed, options: ['check'], stillRunning: false });
      }
    });
  }, [state]);

  const reset = useCallback(() => {
    ticket.current += 1;
    setState({ phase: 'idle' });
  }, []);

  return { state, start, sendAgain, resume, check, reset };
}
