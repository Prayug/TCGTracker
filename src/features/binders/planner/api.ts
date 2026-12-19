import { env } from '../../../config/env';
import type {
  PlannerOptions,
  PlanRequest,
  PlanResponse,
  PlanResult,
  PlanVerification,
  SavedPlan,
} from './types';

export class PlannerApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string | null
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${env.apiUrl}/api/binders${path}`, {
      ...init,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    });
  } catch {
    throw new PlannerApiError(
      'Unable to reach the server. Check your connection and try again.',
      0,
      null
    );
  }
  const body = (await res.json().catch(() => null)) as
    | (T & { error?: string; code?: string; issues?: Array<{ path: string; message: string }> })
    | null;
  if (!res.ok) {
    const issue = body?.issues?.[0];
    const message =
      res.status === 401
        ? 'Sign in to save plans to your account. You can still plan as a guest.'
        : issue
          ? `${issue.path ? `${issue.path}: ` : ''}${issue.message}`
          : (body?.error ?? `The planner answered ${res.status}`);
    throw new PlannerApiError(message, res.status, body?.code ?? null);
  }
  return body as T;
}

export const plannerApi = {
  options: () => call<PlannerOptions>('/plan/constraints'),
  plan: (request: PlanRequest) =>
    call<PlanResponse>('/plan', { method: 'POST', body: JSON.stringify(request) }),
  save: (name: string, prompt: string, plan: PlanResult) =>
    call<{ binder: { id: number } | null; plan: SavedPlan; verification: PlanVerification }>(
      '/plans',
      {
        method: 'POST',
        body: JSON.stringify({ name, prompt, plan }),
      }
    ),
  list: () => call<{ plans: SavedPlan[] }>('/plans'),
  load: (id: number) => call<{ plan: SavedPlan; verification: PlanVerification }>(`/plans/${id}`),
};
