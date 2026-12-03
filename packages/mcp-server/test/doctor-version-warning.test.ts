import assert from "node:assert/strict";
import test from "node:test";
import type { DoctorData, ToolResult } from "@mobile-e2e-mcp/contracts";
import {
  AXE_MIN_VERSION,
  buildVersionWarnings,
  executeDoctor,
  formatDoctorReport,
  parseAxeVersion,
  parseDoctorArgs,
} from "../src/cli/doctor-command.ts";

function doctorResult(axeDetail: string): ToolResult<DoctorData> {
  return {
    status: "success",
    reasonCode: "OK",
    sessionId: "doctor-version",
    durationMs: 1,
    attempts: 1,
    artifacts: [],
    data: {
      checks: [{ name: "axe", status: "pass", detail: axeDetail }],
      devices: { android: [], ios: [] },
      guidance: [
        {
          dependency: "axe",
          status: "warn",
          platformScope: "ios",
          installCommands: ["brew install cameroncooke/axe/axe"],
          verifyCommands: ["axe --version"],
          envHints: [],
        },
      ],
    },
    nextSuggestions: [],
  };
}

test("parseAxeVersion extracts semver triples from axe --version output", () => {
  assert.equal(parseAxeVersion("axe 2.1.0"), "2.1.0");
  assert.equal(parseAxeVersion("axe version 2.2.4 (build 7)"), "2.2.4");
  assert.equal(parseAxeVersion("axe not found"), undefined);
  assert.equal(AXE_MIN_VERSION, "2.2.0");
});

test("doctor warns with a copy-pasteable upgrade command for axe < 2.2.0", () => {
  const oldAxe = doctorResult("axe 2.1.0");
  const report = formatDoctorReport(oldAxe);
  assert.match(report, /AXe version warning/);
  assert.match(report, /2\.1\.0 is older than v2\.2\.0/);
  assert.match(report, /perform_gesture and axe serve require/);
  assert.match(report, /\$ brew upgrade cameroncooke\/axe\/axe/);
  assert.match(report, /\$ axe --version/);
  assert.match(report, /\$ brew install cameroncooke\/axe\/axe/);

  assert.equal(buildVersionWarnings(oldAxe).length > 0, true);
  assert.deepEqual(buildVersionWarnings(doctorResult("axe 2.2.0")), []);
  assert.doesNotMatch(formatDoctorReport(doctorResult("axe 2.2.0")), /AXe version warning/);
});

test("doctor --json includes machine-readable version warnings", async () => {
  const originalLog = console.log;
  const lines: string[] = [];
  console.log = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  try {
    const server = {
      invoke: async () => doctorResult("axe 2.1.3"),
    } as never;
    assert.equal(await executeDoctor(server, ["--json"]), 0);
    const payload = JSON.parse(lines.join("\n")) as {
      versionWarnings?: string[];
      status: string;
    };
    assert.equal(payload.status, "success");
    assert.equal(payload.versionWarnings?.[0]?.includes("2.1.3"), true);
  } finally {
    console.log = originalLog;
  }
});

test("doctor rejects unknown options with exit code 2", async () => {
  const origErr = console.error;
  console.error = () => {};
  try {
    const server = { invoke: async () => doctorResult("axe 2.2.0") } as never;
    assert.equal(await executeDoctor(server, ["--bogus"]), 2);
  } finally {
    console.error = origErr;
  }
});

test("doctor --fix-keyboard defaults to false and reorders booted simulator AppleKeyboards when requested", async () => {
  assert.equal(parseDoctorArgs([]).fixKeyboard, false);
  assert.equal(parseDoctorArgs(["--fix-keyboard"]).fixKeyboard, true);

  const origLog = console.log;
  const output: string[] = [];
  console.log = (...args: unknown[]) => output.push(args.map(String).join(" "));
  let invokeCount = 0;
  const fixedDevices: string[] = [];
  try {
    const server = {
      invoke: async () => {
        invokeCount += 1;
        return {
          ...doctorResult("axe 2.2.0"),
          data: {
            checks: [{ name: "axe", status: "pass", detail: "axe 2.2.0" }],
            devices: {
              android: [],
              ios: [
                {
                  id: "11111111-1111-1111-1111-111111111111",
                  name: "iPad",
                  platform: "ios",
                  state: "Booted",
                  available: true,
                },
                {
                  id: "22222222-2222-2222-2222-222222222222",
                  name: "Shutdown iPad",
                  platform: "ios",
                  state: "Shutdown",
                  available: false,
                },
              ],
            },
            guidance: [],
          },
        } satisfies ToolResult<DoctorData>;
      },
    } as never;

    const code = await executeDoctor(server, ["--json", "--fix-keyboard"], {
      fixIosKeyboard: async (_repoRoot, deviceId) => {
        fixedDevices.push(deviceId);
        return {
          deviceId,
          changed: true,
          previousPrimary: "zh_Hans-Pinyin@sw=Pinyin-Simplified;hw=ABC",
          keyboards: ["en_US@sw=QWERTY;hw=Automatic", "zh_Hans-Pinyin@sw=Pinyin-Simplified;hw=ABC"],
        };
      },
    });
    assert.equal(code, 0);
    assert.deepEqual(fixedDevices, ["11111111-1111-1111-1111-111111111111"]);
    assert.equal(invokeCount, 2, "should re-probe doctor after modifying simulator keyboards");
    const json = JSON.parse(output.join("\n")) as { keyboardFixes?: Array<{ changed: boolean }> };
    assert.equal(json.keyboardFixes?.[0]?.changed, true);
  } finally {
    console.log = origLog;
  }
});

test("parseDoctorArgs accepts --platform macos and --platform=<value>, rejects unknown platforms", async () => {
  assert.equal(parseDoctorArgs(["--platform", "macos"]).platform, "macos");
  assert.equal(parseDoctorArgs(["--platform=ios"]).platform, "ios");
  assert.equal(parseDoctorArgs([]).platform, undefined);

  const origErr = console.error;
  console.error = () => {};
  try {
    const invocations: unknown[] = [];
    const server = {
      invoke: async (_name: string, input: unknown) => {
        invocations.push(input);
        return doctorResult("axe 2.2.0");
      },
    } as never;
    assert.equal(await executeDoctor(server, ["--platform", "windows"]), 2);
    assert.deepEqual(invocations, []);
  } finally {
    console.error = origErr;
  }
});

test("executeDoctor forwards --platform to doctor invocations", async () => {
  const origLog = console.log;
  console.log = () => {};
  try {
    const invocations: unknown[] = [];
    const server = {
      invoke: async (_name: string, input: unknown) => {
        invocations.push(input);
        return doctorResult("axe 2.2.0");
      },
    } as never;
    assert.equal(await executeDoctor(server, ["--platform", "macos"]), 0);
    assert.deepEqual(invocations, [{ includeUnavailable: false, platform: "macos" }]);
  } finally {
    console.log = origLog;
  }
});

test("formatDoctorReport prints macOS devices for scoped results", () => {
  const scoped: ToolResult<DoctorData> = {
    ...doctorResult("axe 2.2.0"),
    data: {
      checks: [],
      devices: {
        android: [],
        ios: [],
        macos: [{ id: "macos-local", name: "macOS local desktop host", platform: "macos", state: "available", available: true }],
      },
      guidance: [],
      platform: "macos",
    },
  };
  const report = formatDoctorReport(scoped);
  assert.match(report, /macOS=1/);
  assert.match(report, /- \[macos\]   macos-local \(macOS local desktop host\) state=available/);
  assert.doesNotMatch(formatDoctorReport(doctorResult("axe 2.2.0")), /macOS=/);
});
