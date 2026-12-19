import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlertInbox, PriceAlert } from '../../../services/alertService';

const api = vi.hoisted(() => ({
  getInbox: vi.fn(),
  getAlerts: vi.fn(),
  markRead: vi.fn(),
  createRule: vi.fn(),
  createAlert: vi.fn(),
}));
const auth = vi.hoisted(() => ({ isAuthenticated: true }));
const local = vi.hoisted(() => ({ createAlert: vi.fn(), getAlerts: vi.fn(() => []) }));

vi.mock('../../../services/alertService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/alertService')>();
  return { ...actual, alertServiceFrontend: api };
});
vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => auth }));
vi.mock('../../../services/authService', () => ({
  authService: { isAuthenticated: () => auth.isAuthenticated },
}));
vi.mock('../../../services/priceTrackingService', () => ({ priceTrackingService: local }));

import { useAlertInbox } from '../useAlertInbox';
import { CardAlertControl } from '../CardAlertControl';
import { unifiedAlertService } from '../../../services/unifiedAlertService';

const inbox = (unreadCount: number, cardName: string): AlertInbox => ({
  unreadCount,
  unreadEvents: unreadCount,
  items: [
    {
      eventId: unreadCount,
      alertId: 1,
      kind: 'above',
      game: 'pokemon',
      cardId: 'swsh7-215',
      cardName,
      finish: null,
      firedAt: '2026-12-18T20:00:00Z',
      readAt: null,
      earlierUnread: 0,
      payload: {
        rule: {
          kind: 'above',
          description: 'Rises to $1,475.00 or more',
          thresholdCents: 147_500,
          thresholdPpm: null,
          version: 1,
        },
        observation: {
          key: 'k',
          value: 148_200,
          unit: 'cents',
          observedDay: '2026-12-18',
          basis: 'TCGplayer market price, Holofoil, Near Mint, Alert policy',
          traceRef: null,
        },
        previous: null,
        baseline: null,
        changePpm: null,
        newMatches: null,
        newMatchCount: null,
        firedAt: '2026-12-18T20:00:00Z',
      },
    },
  ],
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const alert = (overrides: Partial<PriceAlert> = {}): PriceAlert => ({
  id: 7,
  user_id: 1,
  card_id: 'swsh7-215',
  card_name: 'Umbreon VMAX',
  target_price: 1300,
  condition: 'below',
  is_active: true,
  created_at: '2026-12-18T20:00:00Z',
  description: 'Falls to $1,300.00 or less',
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  auth.isAuthenticated = true;
  api.getAlerts.mockResolvedValue([]);
});

describe('useAlertInbox', () => {
  it('a slow answer from before sign-out never repaints the bell', async () => {
    const slow = deferred<AlertInbox>();
    api.getInbox.mockReturnValueOnce(slow.promise);
    const { result, rerender } = renderHook(({ on }) => useAlertInbox(on), {
      initialProps: { on: true },
    });
    rerender({ on: false });
    await act(async () => {
      slow.resolve(inbox(3, 'Account A card'));
      await slow.promise;
    });
    expect(result.current.inbox).toBeNull();
    expect(result.current.status).toBe('idle');
  });

  it('an older request that answers last cannot overwrite a newer inbox', async () => {
    const older = deferred<AlertInbox>();
    const newer = deferred<AlertInbox>();
    api.getInbox.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const { result } = renderHook(() => useAlertInbox(true));
    act(() => {
      void result.current.refresh();
    });
    await act(async () => {
      newer.resolve(inbox(1, 'Newest'));
      await newer.promise;
    });
    await act(async () => {
      older.resolve(inbox(5, 'Stale'));
      await older.promise;
    });
    expect(result.current.inbox?.items[0].cardName).toBe('Newest');
    expect(result.current.inbox?.unreadCount).toBe(1);
  });
});

describe('CardAlertControl', () => {
  const umbreon = { id: 'swsh7-215', name: 'Umbreon VMAX', game: 'pokemon' as const };

  it('prefills from a quote that arrives after the form, and sends the exact print', async () => {
    api.createRule.mockResolvedValue({ alert: alert(), created: true, resumed: false });
    const { rerender } = render(
      <MemoryRouter>
        <CardAlertControl card={umbreon} referenceCents={null} />
      </MemoryRouter>
    );
    const field = screen.getByLabelText('At or under') as HTMLInputElement;
    expect(field.value).toBe('');
    rerender(
      <MemoryRouter>
        <CardAlertControl card={{ ...umbreon, finish: 'holofoil' }} referenceCents={148_203} />
      </MemoryRouter>
    );
    expect((screen.getByLabelText('At or under') as HTMLInputElement).value).toBe('1334');
    fireEvent.click(screen.getByRole('button', { name: 'Set alert' }));
    await screen.findByText(/Alert set: Falls to \$1,300.00 or less/);
    expect(api.createRule).toHaveBeenCalledWith({
      cardId: 'swsh7-215',
      cardName: 'Umbreon VMAX',
      game: 'pokemon',
      finish: 'holofoil',
      kind: 'below',
      thresholdCents: 133_400,
    });
  });

  it('switching to another print clears the saved message and the typed line', async () => {
    api.createRule.mockResolvedValue({ alert: alert(), created: true, resumed: false });
    const { rerender } = render(
      <MemoryRouter>
        <CardAlertControl card={umbreon} referenceCents={148_203} />
      </MemoryRouter>
    );
    fireEvent.change(screen.getByLabelText('At or under'), { target: { value: '1200' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set alert' }));
    await screen.findByText(/Alert set/);
    rerender(
      <MemoryRouter>
        <CardAlertControl
          card={{ id: 'OP05-119', name: 'Monkey.D.Luffy', game: 'onepiece' }}
          referenceCents={null}
        />
      </MemoryRouter>
    );
    expect(screen.queryByText(/Alert set/)).toBeNull();
    expect((screen.getByLabelText('At or under') as HTMLInputElement).value).toBe('');
  });

  it('says when a repeat turned a paused alert back on, and shows a refusal as written', async () => {
    api.createRule.mockResolvedValueOnce({ alert: alert(), created: false, resumed: true });
    render(
      <MemoryRouter>
        <CardAlertControl card={umbreon} referenceCents={148_203} />
      </MemoryRouter>
    );
    expect(screen.getByRole('button', { name: 'Falls to' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Set alert' }));
    await screen.findByText(/You had paused this alert; it is on again/);

    const refusal = Object.assign(new Error('Request failed'), {
      isAxiosError: true,
      response: { status: 400, data: { error: 'Enter a price above $0.00.' } },
    });
    api.createRule.mockRejectedValueOnce(refusal);
    fireEvent.click(screen.getByRole('button', { name: 'Rises to' }));
    fireEvent.click(screen.getByRole('button', { name: 'Set alert' }));
    await screen.findByText('Enter a price above $0.00.');
  });

  it('asks a guest to sign in instead of offering a control that cannot work', () => {
    auth.isAuthenticated = false;
    render(
      <MemoryRouter>
        <CardAlertControl card={umbreon} referenceCents={148_203} />
      </MemoryRouter>
    );
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set alert' })).toBeNull();
  });
});

describe('unifiedAlertService.createAlert', () => {
  it('signed in, a refused create is thrown, never stored on the device as a silent success', async () => {
    api.createAlert.mockRejectedValueOnce(new Error('400'));
    await expect(
      unifiedAlertService.createAlert('OP05-119', 'Monkey.D.Luffy', 10, 'below', {
        alertType: 'volume_drop',
      })
    ).rejects.toThrow('400');
    expect(local.createAlert).not.toHaveBeenCalled();
  });
});
