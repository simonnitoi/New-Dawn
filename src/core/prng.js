/**
 * New Dawn — Deterministic Seeded PRNG (Mulberry32 / SplitMix32)
 * Used by simulation and AI so all runs and saves are 100% reproducible.
 */

export class SeededRNG {
  constructor(seed = 20250101) {
    this.state = (seed >>> 0) || 1;
  }

  /** Returns float in [0, 1). */
  next() {
    let t = (this.state += 0x6D2B79F5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns integer in [min, max] inclusive. */
  int(min, max) {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  getState() {
    return this.state >>> 0;
  }

  setState(s) {
    this.state = (s >>> 0) || 1;
  }
}
