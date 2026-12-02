import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { DoctorData, ToolResult } from "@mobile-e2e-mcp/contracts";
import { parseCaptureArgs } from "../src/cli/capture-command.ts";
import {
  parseCaptureStateStubInput,
  resolveCaptureExtrasFlags,
} from "../src/cli/capture-extras.ts";
import {
  collectChangedFilesFromGit,
  planVerificationFromDiff,
} from "../src/cli/diff-impact-planner.ts";
import { executeDoctor } from "../src/cli/doctor-command.ts";
import { auditSelectorContracts } from "../src/cli/selector-contract-audit.ts";
import { parseVerifyArgs } from "../src/cli/verify-command.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFixture(cwd: string, relative: string, content: string): void {
  const target = path.join(cwd, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content, "utf-8");
}

function doctorResult(): ToolResult<DoctorData> {
  return {
    status: "success",
    reasonCode: "OK",
    sessionId: "doctor-selector",
    durationMs: 1,
    attempts: 1,
    artifacts: [],
    data: {
      checks: [],
      devices: { android: [], ios: [] },
      guidance: [],
    },
    nextSuggestions: [],
  };
}

test("auditSelectorContracts matches Swift, RN, Flutter, Compose and XML declarations", () => {
  const dir = tempDir("m2e-selector-audit-");
  try {
    writeFixture(dir, "flows/login.yaml", [
      "- tap:",
      "    id: \"com.example.app.loginButton\"",
      "- tap:",
      "    resourceId: \"checkout_submit\"",
      "- tap:",
      "    id: \"${dynamic.id}\"",
    ].join("\n"));
    writeFixture(dir, "flows/search.journey.mjs", [
      "export default async (ctx) => {",
      "  await ctx.step('tap result', async () => ctx.tap('search.result.item'));",
      "  await ctx.step('dynamic', async () => ctx.tap('/^search\\\\..*$/'));",
      "};",
    ].join("\n"));
    writeFixture(dir, "source/LoginView.swift", [
      "Button(\"Login\").accessibilityIdentifier(\"com.example.app.loginButton\")",
      "label.accessibilityIdentifier = \"settings.title\"",
    ].join("\n"));
    writeFixture(dir, "source/Checkout.tsx", "return <Button testID=\"checkout_submit\" />;");
    writeFixture(dir, "source/Cart.kt", "Button(modifier = Modifier.testTag(\"cart.remove\"))");
    writeFixture(dir, "source/cart.xml", "<Button android:id=\"@+id/cart_total\" />");

    const result = auditSelectorContracts({ flowsDir: path.join(dir, "flows"), appSourceDir: path.join(dir, "source") });
    assert.equal(result.flowsScanned.length, 2);
    assert.equal(result.sourceFilesScanned.length, 4);
    assert.equal(result.totalSelectorsReferenced, 3);
    assert.deepEqual(result.matchedSelectors.sort(), ["checkout_submit", "com.example.app.loginButton"]);
    assert.deepEqual(result.missingInAppSource, ["search.result.item"]);
    assert.equal(result.passed, false);
    assert.ok(result.dynamicSelectorsSkipped.some((item) => item.includes("${dynamic.id}")));
    assert.ok(result.dynamicSelectorsSkipped.some((item) => item.includes("^search")));

    const noSource = auditSelectorContracts({ flowsDir: path.join(dir, "flows") });
    assert.equal(noSource.passed, true);
    assert.equal(noSource.missingInAppSource.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("auditSelectorContracts passes when every referenced selector is declared", () => {
  const dir = tempDir("m2e-selector-pass-");
  try {
    writeFixture(dir, "flows/a.yaml", "- tap:\n    id: \"native.login.submit\"");
    writeFixture(dir, "src/App.tsx", "const id = nativeID: 'native.login.submit';");
    const result = auditSelectorContracts({ flowsDir: path.join(dir, "flows"), appSourceDir: path.join(dir, "src") });
    assert.equal(result.passed, true);
    assert.deepEqual(result.matchedSelectors, ["native.login.submit"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("doctor --check-selectors --json includes selectorAudit and fails on missing selectors", async () => {
  const dir = tempDir("m2e-doctor-selectors-");
  const originalLog = console.log;
  const output: string[] = [];
  console.log = (...args: unknown[]) => output.push(args.map(String).join(" "));
  try {
    writeFixture(dir, "flows/a.yaml", "- tap:\n    id: \"com.example.app.missing\"");
    const server = { invoke: async () => doctorResult() } as never;
    const code = await executeDoctor(server, [
      "--json",
      "--check-selectors", path.join(dir, "flows"),
      "--app-source", path.join(dir, "src"),
    ]);
    assert.equal(code, 1);
    const payload = JSON.parse(output.join("\n")) as {
      selectorAudit: { passed: boolean; missingInAppSource: string[] };
    };
    assert.equal(payload.selectorAudit.passed, false);
    assert.deepEqual(payload.selectorAudit.missingInAppSource, ["com.example.app.missing"]);
  } finally {
    console.log = originalLog;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("capture flag parsing recognizes --emit-contact-sheet, --contact-sheet-cols and --state-stub", () => {
  const parsed = parseCaptureArgs([
    "--emit-contact-sheet", "out/sheet.png",
    "--contact-sheet-cols", "4",
    "--state-stub", "{\"env\":{\"SEED\":\"1\"}}",
    "--dry-run",
  ]);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.emitContactSheet, true);
  assert.equal(parsed.contactSheetPath, "out/sheet.png");
  assert.equal(parsed.contactSheetCols, 4);
  assert.equal(parsed.dryRun, true);
  assert.match(parsed.stateStubRaw ?? "", /SEED/);

  assert.match(parseCaptureArgs(["--contact-sheet-cols", "99"]).error ?? "", /--contact-sheet-cols/);
  assert.match(parseCaptureArgs(["--state-stub"]).error ?? "", /--state-stub/);

  const extras = resolveCaptureExtrasFlags(["--emit-contact-sheet", "--state-stub", "stub.json"]);
  assert.equal(extras.flags.emitContactSheet, true);
  assert.equal(extras.flags.contactSheetPath, undefined);
  assert.equal(extras.flags.stateStubRaw, "stub.json");
});

test("parseCaptureStateStubInput accepts inline JSON and JSON files with validation", () => {
  const dir = tempDir("m2e-state-stub-");
  try {
    const inline = parseCaptureStateStubInput(
      JSON.stringify({
        env: { SEED: "1" },
        launchUrl: "myapp://seed",
        clearState: true,
        files: [{ source: "fixtures/seed.json", destination: "data/seed.json" }],
      }),
      dir,
    );
    assert.deepEqual(inline.env, { SEED: "1" });
    assert.equal(inline.launchUrl, "myapp://seed");
    assert.equal(inline.clearState, true);
    assert.equal(inline.files?.length, 1);

    const stubPath = path.join(dir, "stub.json");
    writeFileSync(stubPath, JSON.stringify({ env: { FROM_FILE: "yes" } }), "utf-8");
    assert.deepEqual(parseCaptureStateStubInput("stub.json", dir).env, { FROM_FILE: "yes" });

    assert.throws(() => parseCaptureStateStubInput(JSON.stringify({ env: { BAD: 5 } }), dir), /string value/);
    assert.throws(() => parseCaptureStateStubInput("missing.json", dir), /not found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("planVerificationFromDiff narrows impacted flows/journeys via impact map and stems", () => {
  const flows = ["/repo/e2e/checkout.cart.yaml", "/repo/e2e/login.yaml"];
  const journeys = ["/repo/e2e/checkout.journey.mjs"];
  const narrowed = planVerificationFromDiff({
    changedFiles: ["src/features/checkout/cart.ts"],
    availableFlows: flows,
    availableJourneys: journeys,
    impactMap: [{ pattern: "src/features/checkout/", flows: ["checkout.cart.yaml"], journeys: ["checkout.journey.mjs"] }],
  });
  assert.equal(narrowed.fullSuiteFallback, false);
  assert.deepEqual(narrowed.flows, ["/repo/e2e/checkout.cart.yaml"]);
  assert.deepEqual(narrowed.journeys, ["/repo/e2e/checkout.journey.mjs"]);

  const byStem = planVerificationFromDiff({
    changedFiles: ["src/login/screen.ts"],
    availableFlows: flows,
    availableJourneys: journeys,
  });
  assert.equal(byStem.fullSuiteFallback, false);
  assert.deepEqual(byStem.flows, ["/repo/e2e/login.yaml"]);
});

test("planVerificationFromDiff falls back to full suite for shared/unmapped changes", () => {
  const flows = ["/repo/e2e/login.yaml"];
  const shared = planVerificationFromDiff({
    changedFiles: ["package.json"],
    availableFlows: flows,
    availableJourneys: [],
  });
  assert.equal(shared.fullSuiteFallback, true);
  assert.match(shared.fallbackReason ?? "", /shared config/);

  const unmapped = planVerificationFromDiff({
    changedFiles: ["src/unmapped/thing.ts"],
    availableFlows: flows,
    availableJourneys: [],
  });
  assert.equal(unmapped.fullSuiteFallback, true);
  assert.match(unmapped.fallbackReason ?? "", /no flow\/journey mapping/);

  const empty = planVerificationFromDiff({ changedFiles: [], availableFlows: flows, availableJourneys: [] });
  assert.equal(empty.fullSuiteFallback, true);
});

test("collectChangedFilesFromGit uses injectable exec and de-duplicates paths", () => {
  const files = collectChangedFilesFromGit("/repo", "main", (args) => {
    assert.deepEqual(args.slice(0, 2), ["-C", "/repo"]);
    if (args.includes("diff")) {
      return { stdout: "src/a.ts\nsrc/b.ts\n" };
    }
    return { stdout: "src/b.ts\nsrc/c.ts\n" };
  });
  assert.deepEqual(files, ["src/a.ts", "src/b.ts", "src/c.ts"]);
});

test("verify --plan-from-diff CLI parsing accepts optional git ref", () => {
  assert.equal(parseVerifyArgs(["--plan-from-diff"]).planFromDiff, "HEAD");
  assert.equal(parseVerifyArgs(["--plan-from-diff", "main"]).planFromDiff, "main");
  assert.equal(parseVerifyArgs(["--plan-from-diff", "main", "--json"]).json, true);
});
