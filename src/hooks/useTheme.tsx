import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  type Theme,
  applyTheme,
  getSystemTheme,
  getStoredTheme,
  resolveTheme,
  setThemePreference,
} from '../utils/theme';
import { appearanceStore, applyAppearance } from '../features/settings/appearance';

/** What the collector picked: a fixed theme, or whatever the device uses. */
export type ThemeChoice = Theme | 'system';

/** Same key as src/utils/theme.ts, which has no "forget my choice" helper yet. */
const THEME_STORAGE_KEY = 'tcg.theme';

interface ThemeContextValue {
  theme: Theme;
  choice: ThemeChoice;
  setTheme: (theme: Theme) => void;
  setThemeChoice: (choice: ThemeChoice) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setThemeState] = useState<Theme>(() => resolveTheme());
  const [choice, setChoiceState] = useState<ThemeChoice>(() => getStoredTheme() ?? 'system');

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      if (!getStoredTheme()) {
        const next = getSystemTheme();
        applyTheme(next);
        setThemeState(next);
      }
    };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  // The in-app motion choice lives with the theme: both are applied to <html>.
  useEffect(() => {
    applyAppearance();
    return appearanceStore.subscribe(() => applyAppearance());
  }, []);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    setChoiceState(next);
    setThemePreference(next);
  }, []);

  const setThemeChoice = useCallback(
    (next: ThemeChoice) => {
      if (next !== 'system') {
        setTheme(next);
        return;
      }
      try {
        localStorage.removeItem(THEME_STORAGE_KEY);
      } catch {
        /* storage blocked: the device theme still applies for this visit */
      }
      const device = getSystemTheme();
      applyTheme(device);
      setThemeState(device);
      setChoiceState('system');
    },
    [setTheme]
  );

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      setThemePreference(next);
      setChoiceState(next);
      return next;
    });
  }, []);

  const value = useMemo(
    () => ({ theme, choice, setTheme, setThemeChoice, toggleTheme }),
    [theme, choice, setTheme, setThemeChoice, toggleTheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}
