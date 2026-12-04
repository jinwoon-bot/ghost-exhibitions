export const wavePeriodMs = 5400;

export function waveOpacity(elapsedMs, position, direction) {
  const travel = direction * (position - 0.5) * 0.20;
  const crest = Math.cos(2 * Math.PI * (elapsedMs / wavePeriodMs - travel));
  const visible = Math.min(1, Math.max(0, (crest + 0.63) / 1.48));
  return visible * visible * (3 - 2 * visible);
}
