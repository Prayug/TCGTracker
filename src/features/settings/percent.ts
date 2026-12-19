/** Percent text as typed ("13.25") to parts per million, exactly. null: not a valid rate. */
export function parsePercentToPpm(text: string): number | null {
  const m = /^\s*(\d{1,3})?(?:\.(\d{0,4}))?\s*%?\s*$/.exec(text);
  if (!m || (m[1] == null && !m[2])) return null;
  const ppm = Number(m[1] ?? '0') * 10_000 + Number((m[2] ?? '').padEnd(4, '0') || '0');
  return ppm <= 999_999 ? ppm : null;
}

/** Parts per million as a percent without float noise: 132500 -> "13.25". */
export function ppmToPercentText(ppm: number): string {
  const whole = Math.floor(ppm / 10_000);
  const frac = String(ppm % 10_000)
    .padStart(4, '0')
    .replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}
