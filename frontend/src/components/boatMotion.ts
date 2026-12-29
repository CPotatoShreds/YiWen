const EMPTY_WATER_MS = 400;
const CROSSING_MS = 12000;
export const BOAT_ARRIVAL_MS = EMPTY_WATER_MS + CROSSING_MS;

export function driftToBerth(elapsed: number) {
  const time = Math.min(1, Math.max(0, (elapsed - EMPTY_WATER_MS) / CROSSING_MS));
  // 小舟从画外带着水流入场，靠岸时渐渐卸去余势。
  const drift = (4 * time - time ** 4) / 3;
  const swell = Math.sin(Math.PI * time) ** 2;
  const phase = time * 2 * Math.PI;
  return {
    progress: drift + Math.sin(phase * 1.5) * swell * 0.006,
    heave: Math.sin(phase * 2.3) * swell * 0.7,
    roll: Math.cos(phase * 1.7) * swell * 0.008,
    wake: (1 - time ** 3) * 0.13,
  };
}
