export interface Stats {
  n: number;
  mean: number;
  median: number;
  sd: number;
  best: number;
  worst: number;
}

export function computeStats(xs: number[]): Stats | null {
  const n = xs.length;
  if (n === 0) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const median = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const sd = n > 1 ? Math.sqrt(xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1)) : 0;
  return { n, mean, median, sd, best: sorted[0], worst: sorted[n - 1] };
}

export const fmtMs = (ms: number | undefined | null): string => (ms == null ? '—' : `${Math.round(ms)} ms`);
