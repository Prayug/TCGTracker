import { asOneOf, asRecord, createLocalStore, useLocalStore } from './localStore';
import './appearance.css';

/**
 * Motion choice made inside the app, on top of the device setting. "reduce"
 * calms every transition and animation even when the device asks for motion;
 * "system" follows the device. The app never adds motion the device refused.
 */
export const MOTION_CHOICES = ['system', 'reduce'] as const;
export type MotionChoice = (typeof MOTION_CHOICES)[number];

export interface AppearanceSettings {
  motion: MotionChoice;
}

export const APPEARANCE_DEFAULTS: AppearanceSettings = { motion: 'system' };

export const appearanceStore = createLocalStore<AppearanceSettings>({
  key: 'tcg.appearance',
  version: 1,
  defaults: APPEARANCE_DEFAULTS,
  parse(raw) {
    const r = asRecord(raw);
    return { motion: asOneOf(r.motion, MOTION_CHOICES, 'system') };
  },
});

export function useAppearance(): AppearanceSettings {
  return useLocalStore(appearanceStore);
}

export function setAppearance(patch: Partial<AppearanceSettings>): void {
  appearanceStore.set((current) => ({ ...current, ...patch }));
}

/** Mirrors the choice onto <html data-motion> so the stylesheet can honour it. */
export function applyAppearance(settings: AppearanceSettings = appearanceStore.get()): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (settings.motion === 'reduce') root.setAttribute('data-motion', 'reduce');
  else root.removeAttribute('data-motion');
}

/** True when the collector asked for calm motion in the app itself. */
export function appReducesMotion(): boolean {
  return appearanceStore.get().motion === 'reduce';
}
