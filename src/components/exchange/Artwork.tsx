import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { cardImageCandidates } from '../../utils/cardImage';
import { cn } from '@/lib/utils';

export interface ArtworkSource {
  /** Catalog id. For Pokémon TCG ids it lets us find the exact card's art when a URL fails. */
  id?: string | null;
  name: string;
  images?: { small?: string; large?: string } | null;
  number?: string | null;
  set?: { id?: string | null; name?: string | null } | null;
  tcgplayer?: { productId?: string | number } | null;
}

/* ───────────────────────── Ink from art ───────────────────────── */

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

export function plateInk(card: Pick<ArtworkSource, 'id' | 'name' | 'number' | 'set'>): PlateInk {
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
        max === r ? ((g - b) / chroma) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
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

/* ───────────────────────── Artwork ───────────────────────── */

/**
 * Card art at true 63×88 proportions. The image is contained, never cropped
 * or stretched, and nothing is drawn over it. It walks the card's own image
 * URLs before giving up; when no artwork loads the frame becomes a plate
 * drawn from the print's own number, set code and name, never a similar
 * card's art. The frame's size is fixed by its aspect ratio, so neither the
 * image nor the plate shifts the layout.
 */
export function Artwork({
  card,
  printName,
  size = 'small',
  priority = false,
  flat = false,
  forcePlate = false,
  alt,
  onInk,
  className,
}: {
  card: ArtworkSource;
  /** What this print is called on the plate when there is no art ("Reverse Holofoil"). */
  printName?: string;
  size?: 'small' | 'large';
  priority?: boolean;
  /** Drop the physical shadow (dense lists, strips). */
  flat?: boolean;
  /** Show the plate without trying to load art (specimen and review). */
  forcePlate?: boolean;
  alt?: string;
  /** Called once with the ink sampled from the loaded art, or the print's fallback ink. */
  onInk?: (ink: PlateInk) => void;
  className?: string;
}) {
  const key = `${card.id ?? ''}|${card.images?.small ?? ''}|${card.images?.large ?? ''}|${size}`;
  const [state, setState] = useState({ key, tries: 0, loaded: false });
  if (state.key !== key) setState({ key, tries: 0, loaded: false });
  const candidates = forcePlate ? [] : cardImageCandidates(card, size);
  const src = candidates[state.key === key ? state.tries : 0];
  const inkRef = useRef(onInk);
  inkRef.current = onInk;
  const plate = !src;
  const seed = `${card.set?.id ?? ''}|${card.number ?? ''}|${card.id ?? card.name}`;

  useEffect(() => {
    if (plate) inkRef.current?.(inkForHue(seedHue(seed)));
  }, [plate, seed]);

  return (
    <div
      className={cn(
        'card-art relative aspect-[63/88] w-full overflow-hidden [container-type:inline-size]',
        flat && 'shadow-none',
        className
      )}
    >
      {src ? (
        <img
          key={src}
          src={src}
          alt={
            alt ??
            `${card.name}${card.set?.name ? `, ${card.set.name}` : ''}${card.number ? ` No. ${card.number}` : ''}`
          }
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          width={size === 'large' ? 734 : 245}
          height={size === 'large' ? 1024 : 342}
          className={cn(
            'h-full w-full object-contain transition-opacity duration-200',
            state.loaded ? 'opacity-100' : 'opacity-0'
          )}
          onLoad={(e) => {
            setState((p) => (p.key === key ? { ...p, loaded: true } : p));
            if (inkRef.current) {
              const img = e.currentTarget;
              const report = () =>
                inkRef.current?.(inkForHue(sampleHue(img) ?? seedHue(seed)));
              if (typeof window.requestIdleCallback === 'function')
                window.requestIdleCallback(report, { timeout: 400 });
              else window.setTimeout(report, 0);
            }
          }}
          onError={() =>
            setState((p) => (p.key === key ? { ...p, tries: p.tries + 1, loaded: false } : p))
          }
        />
      ) : (
        <ArtPlate card={card} printName={printName} />
      )}
      {src && !state.loaded ? <span aria-hidden className="skeleton absolute inset-0" /> : null}
    </div>
  );
}

/**
 * The fallback: a printer's proof plate. A safe-margin rule, a registration
 * cross and rings counted from the card number, so two prints never share a
 * plate, with the real number, set code and print name set on it in an ink
 * derived from the print.
 */
export function ArtPlate({ card, printName }: { card: ArtworkSource; printName?: string }) {
  const digits = (card.number ?? '').replace(/\D/g, '');
  const rings = 2 + (Number(digits.slice(-2) || 0) % 3);
  const turn = (Number(digits.slice(-6) || 0) * 37) % 90;
  const code = (card.set?.id ?? '').toUpperCase();
  return (
    <div
      role="img"
      aria-label={`${card.name}${code ? `, ${code}` : ''}${card.number ? ` ${card.number}` : ''}: no artwork on file`}
      style={inkStyle(plateInk(card))}
      className="relative h-full w-full border border-border-strong bg-surface-inset text-ink-secondary [border-radius:inherit] [container-type:inline-size]"
    >
      <svg viewBox="0 0 63 88" className="art-ink absolute inset-0 h-full w-full" aria-hidden>
        <g fill="none" stroke="currentColor" strokeWidth=".35">
          <rect x="4" y="4" width="55" height="80" rx="1.6" strokeDasharray="1.4 1.4" />
          <path d="M4 4L59 84M59 4L4 84" opacity=".28" />
          {Array.from({ length: rings }, (_, i) => (
            <circle key={i} cx="31.5" cy="40" r={7 + i * 5} opacity={0.9 - i * 0.2} />
          ))}
          <g transform={`rotate(${turn} 31.5 40)`}>
            <path d="M31.5 16v48M7.5 40h48" opacity=".55" />
          </g>
          <path d="M31.5 1v5M31.5 82v5M1 44h5M57 44h5" />
        </g>
      </svg>
      <div className="absolute inset-0 flex flex-col justify-between p-[9cqw]">
        <span className="flex items-baseline justify-between gap-1 font-mono leading-none [font-size:clamp(7px,8.5cqw,15px)]">
          <span className="truncate">{code}</span>
          <span className="shrink-0">{card.number}</span>
        </span>
        <span className="hidden text-center font-mono font-medium leading-none text-ink-primary [@container(min-width:120px)]:block [font-size:19cqw]">
          {card.number}
        </span>
        <span className="hidden [@container(min-width:120px)]:block">
          <span className="line-clamp-3 block font-display leading-tight text-ink-primary [font-size:clamp(11px,8.5cqw,22px)]">
            {printName ? `${card.name}, ${printName}` : card.name}
          </span>
          <span className="mt-[2cqw] block text-ink-muted [font-size:clamp(9px,5cqw,12px)]">
            No artwork on file
          </span>
        </span>
      </div>
    </div>
  );
}
