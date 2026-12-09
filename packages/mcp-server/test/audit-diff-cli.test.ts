import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { deflateSync } from "node:zlib";
import type { RunComparison } from "@mobile-e2e-mcp/explorer";

const PNG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  let crc = 0xffffffff;
  for (const byte of typeBuf) crc = PNG_CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  for (const byte of data) crc = PNG_CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

async function writeRgbaPng(
  filePath: string,
  width: number,
  height: number,
  pixelColor: (x: number, y: number) => [number, number, number, number],
): Promise<void> {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixelColor(x, y);
      const px = rowStart + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  await writeFile(filePath, png);
}
import {
  executeAudit,
  hasUiAuditRegression,
  parseAuditArgs,
} from "../src/cli/audit-command.ts";
import { executeDiff, parseDiffArgs } from "../src/cli/diff-command.ts";
import { runUnifiedCli } from "../src/cli/unified-cli.ts";

interface Invocation {
  tool: string;
  input: Record<string, unknown>;
}

function okResult(data: Record<string, unknown> = {}) {
  return {
    status: "success",
    reasonCode: "OK",
    sessionId: "sess-1",
    durationMs: 1,
    attempts: 1,
    artifacts: [],
    data: { sessionId: "sess-1", ...data },
    nextSuggestions: [],
  };
}

function auditData(regressed: boolean) {
  return {
    dryRun: true,
    surfaceName: "paywall",
    totalNodes: 4,
    issueCounts: { total: 4 },
    baselineDiff: {
      baselinePath: ".e2e/ui-baseline.json",
      mode: "compare",
      baselineFound: true,
      matchedSurface: true,
      baselineUpdated: false,
      newRegressions: regressed
        ? [{ category: "severeSmallTargets", fingerprint: "fp-1", delta: 1, baselineCount: 0, currentCount: 1 }]
        : [],
      newIssueCounts: { total: regressed ? 1 : 0 },
      preExistingIssueCounts: { total: 0 },
      resolvedIssueCounts: { total: 0 },
      resolvedItems: [],
    },
  };
}

function makeServer(auditResult: ReturnType<typeof okResult>) {
  const invocations: Invocation[] = [];
  const server = {
    invoke: async (tool: string, input: Record<string, unknown>) => {
      invocations.push({ tool, input });
      if (tool === "audit_ui_surface") return auditResult;
      return okResult();
    },
  } as never;
  return { server, invocations };
}

async function captureConsole<T>(fn: () => Promise<T>): Promise<{ result: T; stdout: string; stderr: string }> {
  const originalLog = console.log;
  const originalError = console.error;
  const out: string[] = [];
  const err: string[] = [];
  console.log = (...args: unknown[]) => out.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => err.push(args.map(String).join(" "));
  try {
    return { result: await fn(), stdout: out.join("\n"), stderr: err.join("\n") };
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}

test("parseAuditArgs parses every documented flag", () => {
  const options = parseAuditArgs([
    "--platform", "ios",
    "--device-id", "SIM-1",
    "--app-id", "com.example.app",
    "--baseline-path", ".e2e/ui-baseline.json",
    "--baseline-mode", "update",
    "--output", "artifacts/audit.json",
    "--config", "custom.yaml",
    "--check-wrapped-chips",
    "--dry-run",
    "--json",
    "--fail-on-regression",
    "--help",
  ]);
  assert.equal(options.platform, "ios");
  assert.equal(options.deviceId, "SIM-1");
  assert.equal(options.appId, "com.example.app");
  assert.equal(options.baselinePath, ".e2e/ui-baseline.json");
  assert.equal(options.baselineMode, "update");
  assert.equal(options.output, "artifacts/audit.json");
  assert.equal(options.configPath, "custom.yaml");
  assert.equal(options.checkWrappedChips, true);
  assert.equal(options.dryRun, true);
  assert.equal(options.json, true);
  assert.equal(options.failOnRegression, true);
  assert.equal(options.help, true);
  assert.equal(parseAuditArgs(["--platform", "windows"]).error?.includes("Invalid --platform"), true);
  assert.equal(parseAuditArgs(["--baseline-mode", "nope"]).error?.includes("Invalid --baseline-mode"), true);
});

test("audit runs start_session -> audit_ui_surface -> end_session with .e2e/config.yaml defaults", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-audit-cli-"));
  try {
    await mkdir(path.join(dir, ".e2e"), { recursive: true });
    await writeFile(
      path.join(dir, ".e2e", "config.yaml"),
      [
        "version: 1",
        "platform: android",
        "appId: com.example.app",
        "deviceId: emulator-5554",
        "audit:",
        "  baselinePath: .e2e/ui-baseline.json",
        "  baselineMode: compare",
        "  failOnRegression: true",
        "",
      ].join("\n"),
      "utf-8",
    );

    const { server, invocations } = makeServer(okResult(auditData(true)));
    const captured = await captureConsole(() => executeAudit(server, ["--json"], dir));
    assert.equal(captured.result, 1);
    assert.deepEqual(
      invocations.map((item) => item.tool),
      ["start_session", "audit_ui_surface", "end_session"],
    );
    assert.equal(invocations[0]?.input.appId, "com.example.app");
    assert.equal(invocations[0]?.input.deviceId, "emulator-5554");
    assert.equal(invocations[1]?.input.baselinePath, ".e2e/ui-baseline.json");
    assert.equal(invocations[1]?.input.baselineMode, "compare");
    const payload = JSON.parse(captured.stdout) as {
      regressionDetected: boolean;
      exitCode: number;
      startResult: unknown;
      endResult: unknown;
    };
    assert.equal(payload.regressionDetected, true);
    assert.equal(payload.exitCode, 1);
    assert.ok(payload.startResult && payload.endResult);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("audit --fail-on-regression controls the exit code and --json emits structured output", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-audit-exit-"));
  try {
    const regressed = makeServer(okResult(auditData(true)));
    assert.equal(await executeAudit(regressed.server, ["--fail-on-regression", "--dry-run"], dir), 1);

    const clean = makeServer(okResult(auditData(false)));
    assert.equal(await executeAudit(clean.server, ["--fail-on-regression", "--dry-run"], dir), 0);

    const unguarded = makeServer(okResult(auditData(true)));
    assert.equal(await executeAudit(unguarded.server, ["--dry-run"], dir), 0);

    const failedResult = { ...okResult(auditData(false)), status: "failed" };
    const failed = makeServer(failedResult);
    assert.equal(await executeAudit(failed.server, ["--dry-run"], dir), 1);

    assert.equal(hasUiAuditRegression(failedResult), true);
    assert.equal(hasUiAuditRegression(okResult(auditData(false))), false);

    const jsonRun = makeServer(okResult(auditData(false)));
    const captured = await captureConsole(() =>
      executeAudit(jsonRun.server, ["--json", "--dry-run"], dir),
    );
    const payload = JSON.parse(captured.stdout) as { auditResult: { status: string }; exitCode: number };
    assert.equal(payload.auditResult.status, "success");
    assert.equal(payload.exitCode, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parseDiffArgs parses positional and option flags", () => {
  const options = parseDiffArgs([
    "base", "head", "--markdown", "diff.md", "--html", "diff.html", "--json", "--fail-on-regression",
  ]);
  assert.equal(options.baseDir, "base");
  assert.equal(options.headDir, "head");
  assert.equal(options.markdown, "diff.md");
  assert.equal(options.html, "diff.html");
  assert.equal(options.json, true);
  assert.equal(options.failOnRegression, true);
  assert.equal(parseDiffArgs(["only-one"]).error, undefined);
});

test("diff writes Markdown/HTML, emits JSON, and gates on hasRegressions", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-diff-cli-"));
  try {
    const comparison = {
      hasRegressions: true,
      baseRunId: "base",
      headRunId: "head",
      newPages: ["p1"],
    } as unknown as RunComparison;
    const writes: Record<string, string> = {};
    let received: string[] = [];

    const captured = await captureConsole(() =>
      executeDiff(
        ["base", "head", "--markdown", "out/diff.md", "--html", "out/diff.html", "--json", "--fail-on-regression"],
        {
          computeRunDiff: async (baseDir, headDir) => {
            received = [baseDir, headDir];
            return comparison;
          },
          formatDiffMarkdown: () => "# diff report",
          generateHtmlReport: () => "<!doctype html><html>report</html>",
          writeFile: (filePath, data) => {
            writes[path.relative(dir, filePath)] = data;
          },
        },
        dir,
      ),
    );

    assert.equal(captured.result, 1);
    assert.deepEqual(received, [path.join(dir, "base"), path.join(dir, "head")]);
    assert.equal(writes[path.join("out", "diff.md")], "# diff report");
    assert.match(writes[path.join("out", "diff.html")] ?? "", /<!doctype html>/);
    assert.match(captured.stdout, /"hasRegressions": true/);

    const clean = await executeDiff(
      ["base", "head"],
      {
        computeRunDiff: async () => ({ ...comparison, hasRegressions: false }),
        formatDiffMarkdown: () => "# clean",
      },
      dir,
    );
    assert.equal(clean, 0);

    assert.equal(await executeDiff(["only-one"], {}, dir), 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("unified CLI dispatches audit and diff subcommands", async () => {
  let auditCalled = false;
  let diffCalled = false;
  await runUnifiedCli(["audit", "--help"], {
    executeAudit: async () => {
      auditCalled = true;
      return 0;
    },
    executeDiff: async () => {
      diffCalled = true;
      return 0;
    },
  });
  assert.equal(auditCalled, true);
  assert.equal(diffCalled, false);
  await runUnifiedCli(["diff", "base", "head"], {
    executeAudit: async () => 0,
    executeDiff: async () => {
      diffCalled = true;
      return 0;
    },
  });
  assert.equal(diffCalled, true);

  const help = await captureConsole(() => runUnifiedCli(["--help"]));
  assert.match(help.stdout, /mobile-e2e-mcp audit \[options\]/);
  assert.match(help.stdout, /mobile-e2e-mcp diff <baseDir> <headDir>/);

  assert.equal(parseAuditArgs(["--bogus"]).error?.includes("Unknown option"), true);
  assert.equal(parseAuditArgs(["--output"]).error?.includes("Missing value"), true);
  assert.equal(parseDiffArgs(["a", "b", "--bogus"]).error?.includes("Unknown option"), true);
  assert.equal(parseDiffArgs(["a", "b", "--html"]).error?.includes("Missing value"), true);
  assert.equal(await executeAudit(makeServer(okResult(auditData(false))).server, ["--bogus"]), 2);
  assert.equal(await executeDiff(["a", "b", "--bogus"], {}), 2);
});

test("diff supports dual-layer visual and cross-target matrix modes with status-bar masking and AX gating", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-visual-matrix-diff-"));
  try {
    const makeSurface = async (targetDir: string, surface: string, bodyChanged: boolean, missingIdCount: number) => {
      await mkdir(path.join(targetDir, "screenshots"), { recursive: true });
      await writeRgbaPng(path.join(targetDir, "screenshots", `${surface}.png`), 120, 500, (x, y) => {
        if (y < 30) {
          return bodyChanged ? [0x22, 0x22, 0x22, 0xff] : [0xff, 0xff, 0xff, 0xff];
        }
        if (bodyChanged && y >= 120 && y < 180 && x >= 20 && x < 80) {
          return [0xff, 0x00, 0x00, 0xff];
        }
        return [0x10, 0x20, 0x30, 0xff];
      });
      await writeFile(
        path.join(targetDir, "ax-audit.json"),
        JSON.stringify({
          surfaces: [
            {
              surface,
              counts: {
                edgeClipping: 0,
                siblingOverlaps: 0,
                severeSmallTargets: 0,
                missingA11yId: missingIdCount,
                duplicateA11yIds: 0,
                rawI18nKeys: 0,
                zeroSize: 0,
              },
            },
          ],
        }),
        "utf-8",
      );
    };

    const baseMatrix = path.join(dir, "base-matrix");
    const headMatrix = path.join(dir, "head-matrix");
    await makeSurface(path.join(baseMatrix, "ipad"), "home", false, 0);
    await makeSurface(path.join(headMatrix, "ipad"), "home", true, 2);
    await makeSurface(path.join(baseMatrix, "iphone"), "home", false, 0);
    await makeSurface(path.join(headMatrix, "iphone"), "home", false, 0);

    const diffOutDir = path.join(dir, "diff-out");
    const stripOutDir = path.join(dir, "strips-out");
    const htmlOut = path.join(diffOutDir, "report.html");
    const mdOut = path.join(diffOutDir, "report.md");

    const captured = await captureConsole(() =>
      executeDiff(
        [
          baseMatrix,
          headMatrix,
          "--diff-dir", diffOutDir,
          "--strip-dir", stripOutDir,
          "--html", htmlOut,
          "--markdown", mdOut,
          "--json",
          "--fail-on-regression",
        ],
        {},
        dir,
      ),
    );

    assert.equal(captured.result, 1, "AX regression on ipad/home should fail Layer 1 gate");
    assert.equal(existsSync(path.join(diffOutDir, "diff-summary.json")), true);
    assert.equal(existsSync(htmlOut), true);
    assert.equal(existsSync(mdOut), true);
    assert.equal(existsSync(path.join(diffOutDir, "diffs", "ipad__home.png")), true);
    assert.equal(existsSync(path.join(stripOutDir, "ipad__home-strip.png")), true);
    const htmlBody = await readFile(htmlOut, "utf-8");
    assert.match(htmlBody, /data-filter="review"/);
    assert.match(htmlBody, /data-mode="wipe"/);
    assert.match(htmlBody, /data-mode="blink"/);
    assert.match(htmlBody, /Composite Strip PNG/);
    const parsed = JSON.parse(captured.stdout) as {
      mode: string;
      layer1Passed: boolean;
      summary: { changedSurfaces: number; axRegressions: number };
    };
    assert.equal(parsed.mode, "matrix");
    assert.equal(parsed.layer1Passed, false);
    assert.equal(parsed.summary.changedSurfaces, 1);
    assert.equal(parsed.summary.axRegressions, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("audit forwards --device-name, --appearance, and --ignore-baseline-mismatch", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-audit-meta-cli-"));
  try {
    const { server, invocations } = makeServer(okResult(auditData(false)));
    const captured = await captureConsole(() =>
      executeAudit(
        server,
        [
          "--platform", "ios",
          "--device-id", "SIM-AUDIT-1",
          "--device-name", "iPhone 16 Pro",
          "--appearance", "dark",
          "--baseline-path", ".e2e/ui-baseline.json",
          "--ignore-baseline-mismatch",
          "--dry-run",
          "--json",
        ],
        dir,
      ),
    );
    assert.equal(captured.result, 0);
    const auditCall = invocations.find((entry) => entry.tool === "audit_ui_surface");
    assert.ok(auditCall);
    assert.deepEqual(auditCall.input.baselineMetadata, {
      deviceName: "iPhone 16 Pro",
      appearance: "dark",
      deviceId: "SIM-AUDIT-1",
    });
    assert.equal(auditCall.input.ignoreBaselineMetadataMismatch, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("diff export packages PNGs and MP4s in nested and flat layouts with manifest.json", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-diff-export-"));
  try {
    const run1 = path.join(dir, "run1");
    const run2 = path.join(dir, "run2");
    await mkdir(path.join(run1, "screenshots"), { recursive: true });
    await mkdir(path.join(run1, "videos"), { recursive: true });
    await mkdir(path.join(run2, "screenshots"), { recursive: true });

    await writeFile(
      path.join(run1, "summary.json"),
      JSON.stringify({ target: "ipad", mode: "showcase", locale: "zh", appearance: "dark" }),
      "utf-8",
    );
    await writeFile(
      path.join(run2, "ax-audit.json"),
      JSON.stringify({ target: "ipad", mode: "showcase", locale: "zh", appearance: "dark" }),
      "utf-8",
    );
    await writeRgbaPng(path.join(run1, "screenshots", "home.png"), 64, 48, () => [0x11, 0x22, 0x33, 0xff]);
    await writeFile(path.join(run1, "videos", "flow.mp4"), Buffer.from("fake-mp4-1"));
    await writeRgbaPng(path.join(run2, "screenshots", "home.png"), 32, 24, () => [0x44, 0x55, 0x66, 0xff]);

    // Missing --out exits 2
    assert.equal(await executeDiff(["export", run1], {}, dir), 2);

    const nestedOut = path.join(dir, "bundle-nested");
    const nestedCap = await captureConsole(() =>
      executeDiff(["export", run1, "--out", nestedOut, "--json"], {}, dir),
    );
    assert.equal(nestedCap.result, 0);
    assert.equal(
      existsSync(path.join(nestedOut, "ipad", "showcase", "zh-dark", "screenshots", "home.png")),
      true,
    );
    assert.equal(
      existsSync(path.join(nestedOut, "ipad", "showcase", "zh-dark", "videos", "flow.mp4")),
      true,
    );
    const nestedManifest = JSON.parse(await readFile(path.join(nestedOut, "manifest.json"), "utf-8")) as {
      schemaVersion: string;
      screenshots: number;
      videos: number;
      items: Array<{ kind: string; width?: number; height?: number }>;
    };
    assert.equal(nestedManifest.schemaVersion, "e2e-media-bundle/v1");
    assert.equal(nestedManifest.screenshots, 1);
    assert.equal(nestedManifest.videos, 1);
    assert.equal(nestedManifest.items.find((i) => i.kind === "screenshot")?.width, 64);
    assert.equal(nestedManifest.items.find((i) => i.kind === "screenshot")?.height, 48);

    const flatOut = path.join(dir, "bundle-flat");
    const flatCap = await captureConsole(() =>
      executeDiff(["export", run1, run2, "--out", flatOut, "--flat", "--json"], {}, dir),
    );
    assert.equal(flatCap.result, 0);
    assert.equal(existsSync(path.join(flatOut, "screenshots", "ipad_showcase_zh_dark__home.png")), true);
    assert.equal(existsSync(path.join(flatOut, "screenshots", "ipad_showcase_zh_dark_2__home.png")), true);
    assert.equal(existsSync(path.join(flatOut, "videos", "ipad_showcase_zh_dark__flow.mp4")), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("diff supports --wipe-video with DI clip/reel hooks, HTML <video> rendering, and graceful warning fallback", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-wipe-video-"));
  try {
    const baseDir = path.join(dir, "base");
    const headDir = path.join(dir, "head");
    await mkdir(path.join(baseDir, "screenshots"), { recursive: true });
    await mkdir(path.join(headDir, "screenshots"), { recursive: true });
    await writeRgbaPng(path.join(baseDir, "screenshots", "reader.png"), 60, 80, () => [0x10, 0x10, 0x10, 0xff]);
    await writeRgbaPng(path.join(headDir, "screenshots", "reader.png"), 60, 80, () => [0xff, 0x10, 0x10, 0xff]);

    const parsed = parseDiffArgs([baseDir, headDir, "--wipe-video", "--wipe-duration", "1.5", "--hold-duration", "0.5", "--ignore-bottom-px", "48"]);
    assert.equal(parsed.wipeVideo, true);
    assert.equal(parsed.wipeDurationSec, 1.5);
    assert.equal(parsed.holdDurationSec, 0.5);
    assert.equal(parsed.ignoreBottomPx, 48);
    assert.equal(Boolean(parseDiffArgs([baseDir, headDir, "--ignore-bottom-px", "-1"]).error), true);
    assert.equal(Boolean(parseDiffArgs([baseDir, headDir, "--wipe-duration", "0"]).error), true);

    const wipeDir = path.join(dir, "wipes");
    const htmlOut = path.join(dir, "diff.html");
    const captured = await captureConsole(() =>
      executeDiff(
        [
          baseDir,
          headDir,
          "--wipe-video",
          "--wipe-dir", wipeDir,
          "--wipe-duration", "1.5",
          "--hold-duration", "0.5",
          "--html", htmlOut,
          "--json",
        ],
        {
          generateWipeVideoFn: async ({ outputPath }) => {
            await mkdir(path.dirname(outputPath), { recursive: true });
            await writeFile(outputPath, "clip-mp4", "utf-8");
            return { ok: true, outputPath };
          },
          concatWipeVideosFn: async (clips, outputPath) => {
            assert.equal(clips.length, 1);
            await writeFile(outputPath, "reel-mp4", "utf-8");
            return { ok: true, outputPath };
          },
        },
        dir,
      ),
    );
    assert.equal(captured.result, 0);
    const jsonOut = JSON.parse(captured.stdout) as { wipeReelPath?: string };
    assert.equal(jsonOut.wipeReelPath, path.join(wipeDir, "reel_all_wipes.mp4"));
    const html = await readFile(htmlOut, "utf-8");
    assert.match(html, /data-mode="video"/);
    assert.match(html, /<video controls muted loop playsinline/);
    assert.match(html, /reel_all_wipes\.mp4/);

    // Missing ffmpeg degrades gracefully with warnings instead of crashing diff
    const warnCap = await captureConsole(() =>
      executeDiff(
        [baseDir, headDir, "--wipe-video", "--json"],
        {
          generateWipeVideoFn: async () => ({
            ok: false,
            warning: "ffmpeg binary not found in PATH; skipped wipe video generation.",
          }),
        },
        dir,
      ),
    );
    assert.equal(warnCap.result, 0);
    const warnJson = JSON.parse(warnCap.stdout) as { wipeVideoWarnings?: string[] };
    assert.match(warnJson.wipeVideoWarnings?.[0] ?? "", /ffmpeg binary not found/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("audit --check-wrapped-chips forwards to audit_ui_surface input", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-audit-chips-"));
  try {
    const { server, invocations } = makeServer(okResult(auditData(false)));
    const captured = await captureConsole(() =>
      executeAudit(server, ["--json", "--dry-run", "--check-wrapped-chips"], dir),
    );
    assert.equal(captured.result, 0);
    const auditInput = invocations.find((item) => item.tool === "audit_ui_surface")?.input;
    assert.equal(auditInput?.checkWrappedChips, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
