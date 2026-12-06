import assert from "node:assert/strict";

export interface Rng {
  next(): number;
}

export type Generator<T> = (rng: Rng) => T;

export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  return {
    next(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}

export function genInt(min: number, max: number): Generator<number> {
  return (rng) => Math.floor(rng.next() * (max - min + 1)) + min;
}

export function genFloat(min: number, max: number): Generator<number> {
  return (rng) => min + rng.next() * (max - min);
}

export function genBool(): Generator<boolean> {
  return (rng) => rng.next() < 0.5;
}

export function genOneOf<T>(values: readonly T[]): Generator<T> {
  return (rng) => values[Math.floor(rng.next() * values.length)] as T;
}

export const ALPHA_NUM_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-";

export function genString(options?: {
  minLen?: number;
  maxLen?: number;
  alphabet?: string;
}): Generator<string> {
  const minLen = options?.minLen ?? 0;
  const maxLen = options?.maxLen ?? 24;
  const alphabet = options?.alphabet ?? ALPHA_NUM_CHARS;
  return (rng) => {
    const len = Math.floor(rng.next() * (maxLen - minLen + 1)) + minLen;
    let out = "";
    for (let i = 0; i < len; i += 1) {
      out += alphabet[Math.floor(rng.next() * alphabet.length)];
    }
    return out;
  };
}

export function genArray<T>(
  itemGen: Generator<T>,
  options?: { minLen?: number; maxLen?: number },
): Generator<T[]> {
  const minLen = options?.minLen ?? 0;
  const maxLen = options?.maxLen ?? 12;
  return (rng) => {
    const len = Math.floor(rng.next() * (maxLen - minLen + 1)) + minLen;
    const out: T[] = [];
    for (let i = 0; i < len; i += 1) {
      out.push(itemGen(rng));
    }
    return out;
  };
}

export function genSubset<T>(items: readonly T[]): Generator<T[]> {
  return (rng) => items.filter(() => rng.next() < 0.5);
}

export function genShuffled<T>(items: readonly T[]): Generator<T[]> {
  return (rng) => {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng.next() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  };
}

function defaultShrink<T>(value: T): T[] {
  if (Array.isArray(value) && value.length > 0) {
    const candidates: T[] = [];
    if (value.length > 1) {
      candidates.push(value.slice(0, Math.floor(value.length / 2)) as unknown as T);
      candidates.push(value.slice(1) as unknown as T);
      candidates.push(value.slice(0, -1) as unknown as T);
    } else {
      candidates.push([] as unknown as T);
    }
    return candidates;
  }
  if (typeof value === "string" && value.length > 1) {
    return [value.slice(0, Math.floor(value.length / 2)) as unknown as T, value.slice(1) as unknown as T];
  }
  return [];
}

export function assertProperty<T>(config: {
  name: string;
  seed?: number;
  runs?: number;
  gen: Generator<T>;
  shrink?: (value: T) => T[];
  predicate: (value: T) => boolean | void;
}): void {
  const seed = config.seed ?? 0x517cc1b7;
  const runs = config.runs ?? 200;
  const rng = createRng(seed);
  const shrinkFn = config.shrink ?? defaultShrink;

  const check = (value: T): Error | undefined => {
    try {
      const ok = config.predicate(value);
      if (ok === false) {
        return new Error("predicate returned false");
      }
      return undefined;
    } catch (err) {
      return err instanceof Error ? err : new Error(String(err));
    }
  };

  for (let i = 0; i < runs; i += 1) {
    const sample = config.gen(rng);
    const err = check(sample);
    if (err) {
      let best = sample;
      let bestErr = err;
      for (let step = 0; step < 12; step += 1) {
        let improved = false;
        for (const candidate of shrinkFn(best)) {
          const nextErr = check(candidate);
          if (nextErr) {
            best = candidate;
            bestErr = nextErr;
            improved = true;
            break;
          }
        }
        if (!improved) break;
      }
      assert.fail(
        `Property "${config.name}" failed at iteration ${i} (seed=${seed}): ${bestErr.message}\nCounterexample: ${JSON.stringify(best)}`,
      );
    }
  }
}

export async function assertAsyncProperty<T>(config: {
  name: string;
  seed?: number;
  runs?: number;
  gen: Generator<T>;
  predicate: (value: T) => Promise<boolean | void>;
}): Promise<void> {
  const seed = config.seed ?? 0x517cc1b7;
  const runs = config.runs ?? 40;
  const rng = createRng(seed);

  for (let i = 0; i < runs; i += 1) {
    const sample = config.gen(rng);
    try {
      const ok = await config.predicate(sample);
      if (ok === false) {
        assert.fail("predicate returned false");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      assert.fail(
        `Async property "${config.name}" failed at iteration ${i} (seed=${seed}): ${message}\nCounterexample: ${JSON.stringify(sample)}`,
      );
    }
  }
}
