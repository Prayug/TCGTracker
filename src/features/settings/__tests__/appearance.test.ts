import { afterEach, describe, expect, it } from 'vitest';
import { act } from '@testing-library/react';
import { appReducesMotion, appearanceStore, applyAppearance, setAppearance } from '../appearance';
import { parsePercentToPpm, ppmToPercentText } from '../percent';

afterEach(() => {
  act(() => appearanceStore.reset());
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-motion');
});

describe('appearance settings', () => {
  it('follows the device by default and survives a corrupt stored value', () => {
    expect(appearanceStore.get().motion).toBe('system');
    window.localStorage.setItem(
      'tcg.appearance',
      JSON.stringify({ v: 1, data: { motion: 'zoom' } })
    );
    window.dispatchEvent(new StorageEvent('storage', { key: 'tcg.appearance' }));
    expect(appearanceStore.get().motion).toBe('system');
  });

  it('mirrors reduce motion onto the document and removes it again', () => {
    setAppearance({ motion: 'reduce' });
    applyAppearance();
    expect(document.documentElement.getAttribute('data-motion')).toBe('reduce');
    expect(appReducesMotion()).toBe(true);
    setAppearance({ motion: 'system' });
    applyAppearance();
    expect(document.documentElement.hasAttribute('data-motion')).toBe(false);
  });
});

describe('percent fields', () => {
  it('turns typed percentages into exact parts per million', () => {
    expect(parsePercentToPpm('13.25')).toBe(132_500);
    expect(parsePercentToPpm('0')).toBe(0);
    expect(parsePercentToPpm('8.875%')).toBe(88_750);
    expect(parsePercentToPpm('.5')).toBe(5_000);
    expect(parsePercentToPpm('2.9999')).toBe(29_999);
  });

  it('refuses text that is not a rate under 100%', () => {
    expect(parsePercentToPpm('')).toBeNull();
    expect(parsePercentToPpm('abc')).toBeNull();
    expect(parsePercentToPpm('100')).toBeNull();
    expect(parsePercentToPpm('1.23456')).toBeNull();
    expect(parsePercentToPpm('-3')).toBeNull();
  });

  it('prints rates without float noise', () => {
    expect(ppmToPercentText(132_500)).toBe('13.25');
    expect(ppmToPercentText(0)).toBe('0');
    expect(ppmToPercentText(29_000)).toBe('2.9');
    expect(ppmToPercentText(88_750)).toBe('8.875');
  });
});
