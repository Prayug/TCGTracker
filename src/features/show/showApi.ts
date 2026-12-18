import axios from 'axios';
import type { show } from '@tcgtracker/shared';
import { buildApiUrl } from '../../config/env';
import '../../config/apiClient';

/**
 * The Card Show Mode API (/api/show). Every call answers the `data` of
 * `{ success, data }` or throws a ShowApiError that says whether a retry can
 * help: only a lost connection, a busy server or a gateway fault can.
 */

export type ShowErrorCode = show.ShowApiErrorCode | 'network';

export class ShowApiError extends Error {
  readonly status: number | null;
  readonly code: ShowErrorCode;
  readonly body: Record<string, unknown> | null;

  constructor(
    message: string,
    status: number | null,
    code: ShowErrorCode,
    body: Record<string, unknown> | null
  ) {
    super(message);
    this.name = 'ShowApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }

  /**
   * Sending the same request again later can succeed: no connection, a busy or
   * unreachable server, a timeout or a rate limit. Other refusals never will.
   */
  get retryable(): boolean {
    return this.status == null || [408, 429, 502, 503, 504].includes(this.status);
  }

  /** The session ended. The request is fine and can go once the collector signs in again. */
  get needsSignIn(): boolean {
    return this.status === 401;
  }
}

type Method = 'GET' | 'PUT' | 'POST' | 'DELETE';

async function call<T>(method: Method, path: string, body?: unknown): Promise<T> {
  try {
    const res = await axios.request<{ success?: boolean; data?: T }>({
      method,
      url: buildApiUrl(`/api/show${path}`),
      data: body,
      timeout: 15_000,
    });
    return res.data.data as T;
  } catch (error) {
    if (axios.isAxiosError(error) && error.response) {
      const data = (error.response.data ?? null) as Record<string, unknown> | null;
      const message =
        typeof data?.error === 'string' ? data.error : `Request failed (${error.response.status})`;
      const code = (typeof data?.code === 'string' ? data.code : 'internal_error') as ShowErrorCode;
      throw new ShowApiError(message, error.response.status, code, data);
    }
    throw new ShowApiError('No connection', null, 'network', null);
  }
}

const seg = (value: string) => encodeURIComponent(value);
const sessionPath = (sessionId: string) => `/sessions/${seg(sessionId)}`;
const offerPath = (sessionId: string, offerId: string) =>
  `${sessionPath(sessionId)}/offers/${seg(offerId)}`;

export const showApi = {
  listSessions: () => call<show.ShowSession[]>('GET', '/sessions'),
  getSession: (sessionId: string) => call<show.ShowSessionState>('GET', sessionPath(sessionId)),
  putSession: (sessionId: string, input: show.ShowSessionInput) =>
    call<show.ShowSessionState>('PUT', sessionPath(sessionId), input),
  closeSession: (sessionId: string) =>
    call<show.ShowSessionState>('POST', `${sessionPath(sessionId)}/close`, {}),
  summary: (sessionId: string) =>
    call<show.ShowDaySummary>('GET', `${sessionPath(sessionId)}/summary`),
  putItem: (sessionId: string, itemId: string, input: show.ShowStackItemInput) =>
    call<show.ShowSessionState>('PUT', `${sessionPath(sessionId)}/stack/${seg(itemId)}`, input),
  deleteItem: (sessionId: string, itemId: string) =>
    call<show.ShowSessionState>('DELETE', `${sessionPath(sessionId)}/stack/${seg(itemId)}`),
  putOffer: (sessionId: string, offerId: string, input: show.ShowOfferInput) =>
    call<show.ShowOffer>('PUT', offerPath(sessionId, offerId), input),
  decline: (sessionId: string, offerId: string, reason: string | null) =>
    call<show.ShowOffer>('POST', `${offerPath(sessionId, offerId)}/decline`, { reason }),
  share: (sessionId: string, offerId: string) =>
    call<show.ShowOfferShare>('POST', `${offerPath(sessionId, offerId)}/share`, {}),
  revokeShare: (sessionId: string, offerId: string) =>
    call<{ revoked: number }>('DELETE', `${offerPath(sessionId, offerId)}/share`),
  preview: (sessionId: string, offerId: string, input: show.ShowAcceptInput) =>
    call<show.ShowAcceptancePreview>('POST', `${offerPath(sessionId, offerId)}/preview`, input),
  accept: (sessionId: string, offerId: string, request: show.ShowAcceptRequest) =>
    call<show.ShowTransaction>('POST', `${offerPath(sessionId, offerId)}/accept`, request),
  undo: (transactionId: string) =>
    call<show.ShowTransaction>('POST', `/transactions/${seg(transactionId)}/undo`, {}),
  sellerOffer: (token: string) => call<show.SellerOffer>('GET', `/offer/${seg(token)}`),
};

/** A device-minted id the API accepts ([A-Za-z0-9._:-]). */
export function mintId(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${random.slice(0, 20)}`;
}
