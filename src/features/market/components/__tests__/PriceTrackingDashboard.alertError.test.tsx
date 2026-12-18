import type { ReactNode } from 'react';
import { AxiosError, type AxiosResponse } from 'axios';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PriceTrackingDashboard } from '../PriceTrackingDashboard';

const createAlert = vi.fn();

// focus-trap needs a layout engine to find tabbable nodes, which jsdom lacks.
vi.mock('focus-trap-react', () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));

vi.mock('../../../../services/unifiedAlertService', () => ({
  unifiedAlertService: { createAlert: (...args: unknown[]) => createAlert(...args) },
}));
vi.mock('../../../../contexts/GameContext', () => ({
  useGame: () => ({ game: 'pokemon', isOnePiece: false, isPokemon: true }),
}));
vi.mock('../../../../services/priceTrackingService', () => ({
  priceTrackingService: { getTrackedCards: () => [], createAlert: vi.fn() },
}));
vi.mock('../../../../services/vaultService', () => ({
  vaultService: { getVaultCards: () => [] },
}));
vi.mock('../../../../services/authService', () => ({
  authService: { isAuthenticated: () => true },
}));
vi.mock('../../../../services/gradedPricesApi', () => ({
  fetchTopGradedPremiums: () => Promise.resolve([]),
}));
vi.mock('../../../../components/common/OnboardingChecklist', () => ({
  markOnboardingStep: () => undefined,
}));
// The panels fetch their own data; only the grade list's alert button matters here.
vi.mock('../GradeWorthinessList', () => ({
  GradeWorthinessList: ({
    onAlertPremium,
  }: {
    onAlertPremium: (card: {
      cardId: string;
      cardName: string;
      premiumPct: number;
      rawPrice: number;
    }) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        onAlertPremium({ cardId: 'base1-4', cardName: 'Charizard', premiumPct: 40, rawPrice: 120 })
      }
    >
      Alert on premium
    </button>
  ),
}));
vi.mock('../GradeComparisonStage', () => ({ GradeComparisonStage: () => null }));
vi.mock('../SlabMarketPanels', () => ({
  CrossGraderArbPanel: () => null,
  PremiumMoversPanel: () => null,
  TopPremiumsPanel: () => null,
}));
vi.mock('../SlabInsightsPanels', () => ({
  CrackRegradePanel: () => null,
  GradeLadderPanel: () => null,
  PopRegimePanel: () => null,
  SlabBookPanel: () => null,
}));
vi.mock('../CardComparePanel', () => ({ CardComparePanel: () => null }));
vi.mock('../../../market-insights/components/MarketInsightsPage', () => ({
  SlabInsightsPanel: () => null,
}));

function refusal(status: number, message: string): AxiosError {
  const response = { status, data: { error: message } } as AxiosResponse;
  return new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, response);
}

async function openAndSubmit() {
  render(
    <MemoryRouter>
      <PriceTrackingDashboard />
    </MemoryRouter>
  );
  fireEvent.click(screen.getByRole('button', { name: 'Alert on premium' }));
  const dialog = await screen.findByRole('dialog', { name: 'Create alert' });
  const submit = Array.from(dialog.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === 'Create alert'
  );
  expect(submit).toBeDefined();
  fireEvent.click(submit!);
  return dialog;
}

describe('PriceTrackingDashboard alert form', () => {
  beforeEach(() => {
    createAlert.mockReset();
  });

  it('keeps the form open and shows the server’s reason when an alert is refused', async () => {
    createAlert.mockRejectedValue(refusal(400, 'A graded-premium alert needs a PSA 10 price.'));
    const dialog = await openAndSubmit();

    const message = await screen.findByRole('alert');
    expect(message.textContent).toBe('A graded-premium alert needs a PSA 10 price.');
    expect(dialog.isConnected).toBe(true);
    expect(createAlert).toHaveBeenCalledTimes(1);
    expect(createAlert.mock.calls[0][0]).toBe('base1-4');
  });

  it('says the alert was not saved when the failure has no reason to show', async () => {
    createAlert.mockRejectedValue(new Error('Network Error'));
    await openAndSubmit();

    const message = await screen.findByRole('alert');
    expect(message.textContent).toBe('The alert was not saved. Try again.');
    expect(screen.getByRole('dialog', { name: 'Create alert' })).toBeTruthy();
  });

  it('closes the form when the alert is saved', async () => {
    createAlert.mockResolvedValue(undefined);
    await openAndSubmit();

    await vi.waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Create alert' })).toBeNull();
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
