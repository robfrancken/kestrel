// Deterministic randomness, so fixtures, ids and latencies are the same on every run (and in every test).

export type Rng = () => number;

/** mulberry32: a small, fast seeded generator returning [0, 1). */
export function seededRng(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 32-bit FNV-1a hash, for seeding a generator from a name. */
export function hashString(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** An integer in [min, max]. */
export const between = (rng: Rng, min: number, max: number): number =>
  min + Math.floor(rng() * (max - min + 1));

/** One element of a non-empty list. */
export function pick<T>(rng: Rng, items: readonly T[]): T {
  const item = items[Math.floor(rng() * items.length)];
  if (item === undefined) throw new RangeError('pick() needs a non-empty list');
  return item;
}

/** A UUIDv7 string (spec 02 §1) from a timestamp and the generator. */
export function uuidv7(time: number, rng: Rng): string {
  const hex = (value: number, width: number): string => Math.floor(value).toString(16).padStart(width, '0');
  const ms = hex(time, 12);
  const randomA = hex(rng() * 0x1000, 3);
  const variant = hex(0x8000 + rng() * 0x4000, 4);
  const tail = hex(rng() * 0x1000000, 6) + hex(rng() * 0x1000000, 6);
  return `${ms.slice(0, 8)}-${ms.slice(8)}-7${randomA}-${variant}-${tail}`;
}
