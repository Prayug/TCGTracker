import type { CSSProperties } from 'react';

/**
 * Ink for a print: a hue sampled from its art, or derived from its set and
 * number when the art cannot be read, always walked to a contrast-safe
 * lightness for paper and for graphite.
 */

interface InkSeed {
  id?: string | null;
  name: string;
  number?: string | null;
  set?: { id?: string | null; name?: string | null } | null;
}

const PAPER = [245, 242, 234] as const;
const GRAPHITE = [23, 29, 33] as const;

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

function luminance([r, g, b]: readonly [number, number, number]): number {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio between two sRGB colours. */
export function contrastRatio(
  a: readonly [number, number, number],
  b: readonly [number, number, number]
): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export interface PlateInk {
  hue: number;
  /** Ink for paper (light theme): at least 4.5:1 on the base surface. */
  light: string;
  /** Ink for graphite (dark theme): at least 4.5:1 on the base surface. */
  dark: string;
}

/**
 * A restrained ink at a given hue that is always readable: lightness is walked
 * away from the surface until the contrast is at least 4.5:1, so any sampled
 * or derived hue is safe on paper and on graphite.
 */
export function inkForHue(hue: number): PlateInk {
  const h = ((Math.round(hue) % 360) + 360) % 360;
  let light = 0.4;
  while (light > 0.1 && contrastRatio(hslToRgb(h, 0.42, light), PAPER) < 4.5) light -= 0.01;
  let dark = 0.66;
  while (dark < 0.92 && contrastRatio(hslToRgb(h, 0.5, dark), GRAPHITE) < 4.5) dark += 0.01;
  const css = (rgb: [number, number, number]) => `rgb(${rgb[0]} ${rgb[1]} ${rgb[2]})`;
  return { hue: h, light: css(hslToRgb(h, 0.42, light)), dark: css(hslToRgb(h, 0.5, dark)) };
}

/** The deterministic fallback hue for a print: the same set and number always give the same ink. */
export function seedHue(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 360;
}

export function plateInk(card: InkSeed): PlateInk {
  return inkForHue(seedHue(`${card.set?.id ?? ''}|${card.number ?? ''}|${card.id ?? card.name}`));
}

/**
 * The dominant saturated hue of a decoded image, or null when the pixels
 * cannot be read (another origin without CORS) or the art is near grey.
 * Reads an 8×8 downscale: about a third of a millisecond, once per image.
 */
export function sampleHue(img: HTMLImageElement): number | null {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 8;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, 8, 8);
    const { data } = ctx.getImageData(0, 0, 8, 8);
    let x = 0;
    let y = 0;
    let weight = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i] / 255;
      const g = data[i + 1] / 255;
      const b = data[i + 2] / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const chroma = max - min;
      if (chroma < 0.12) continue;
      let hue =
        max === r
          ? ((g - b) / chroma) % 6
          : max === g
            ? (b - r) / chroma + 2
            : (r - g) / chroma + 4;
      hue = (hue * 60 + 360) % 360;
      x += Math.cos((hue * Math.PI) / 180) * chroma;
      y += Math.sin((hue * Math.PI) / 180) * chroma;
      weight += chroma;
    }
    if (weight < 1.5) return null;
    return (Math.round((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360;
  } catch {
    return null;
  }
}

/** Style that exposes an ink to `.art-ink`, `.art-ink-rule` and `.art-ink-wash` descendants. */
export function inkStyle(ink: PlateInk | null | undefined): CSSProperties | undefined {
  if (!ink) return undefined;
  return { '--art-ink-light': ink.light, '--art-ink-dark': ink.dark } as CSSProperties;
}
