import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

const DEFAULT_SAFE_SEGMENT_PATTERN = /^[A-Za-z0-9._:-]+$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isEnoentError(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT";
}

/**
 * Validates that an identifier used as a single path segment cannot escape its
 * parent directory via empty strings, path separators, or dot segments ("." / "..").
 */
export function assertSafePathSegment(
  input: string,
  label: string,
  pattern: RegExp = DEFAULT_SAFE_SEGMENT_PATTERN,
): void {
  if (
    !input
    || input === "."
    || input === ".."
    || input.includes("..")
    || !pattern.test(input)
  ) {
    throw new Error(`Invalid ${label} for persistence: ${input}`);
  }
}

export async function writeJsonFileAtomic(absolutePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(absolutePath), { recursive: true });
  const tempPath = path.join(path.dirname(absolutePath), `.${path.basename(absolutePath)}.${randomUUID()}.tmp`);
  try {
    await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await rename(tempPath, absolutePath);
  } catch (error: unknown) {
    await unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

export async function withLockDirectory<T>(
  lockPath: string,
  label: string,
  task: () => Promise<T>,
  options?: { maxAttempts?: number; pollMs?: number },
): Promise<{ value: T; waitedMs: number }> {
  const maxAttempts = options?.maxAttempts ?? 50;
  const pollMs = options?.pollMs ?? 10;
  await mkdir(path.dirname(lockPath), { recursive: true });
  const started = Date.now();
  let acquired = false;
  for (let attempts = 0; attempts < maxAttempts; attempts += 1) {
    try {
      await mkdir(lockPath, { recursive: false });
      acquired = true;
      break;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }

  if (!acquired) {
    throw new Error(`Timed out acquiring ${label}`);
  }

  const waitedMs = Date.now() - started;
  try {
    const value = await task();
    return { value, waitedMs };
  } finally {
    await rm(lockPath, { recursive: true, force: true }).catch(() => undefined);
  }
}
