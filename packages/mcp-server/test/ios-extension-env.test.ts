import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  addMediaToIosSimulator,
  openIosDeepLink,
  resolveIosAppGroupContainer,
  setIosSimulatorPermission,
  stageFilesIntoIosContainer,
  type IosSimctlExecFn,
} from "../src/cli/ios-extension-env.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function execResult(stdout: string, exitCode = 0, stderr = "") {
  return async () => ({ stdout, stderr, exitCode });
}

const DEVICE = "DEVICE-UDID";
const BUNDLE = "com.example.app";

test("resolveIosAppGroupContainer returns a single absolute path", async () => {
  const root = tempDir("m2e-group-");
  try {
    let captured: string[] | undefined;
    const execFn: IosSimctlExecFn = async (_command, args) => {
      captured = args;
      return { stdout: `${root}\n`, exitCode: 0 };
    };
    const resolved = await resolveIosAppGroupContainer(DEVICE, BUNDLE, undefined, execFn);
    assert.equal(resolved, root);
    assert.deepEqual(captured, [
      "simctl", "get_app_container", DEVICE, BUNDLE, "groups",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveIosAppGroupContainer parses multi-line groups output", async () => {
  const groupA = tempDir("m2e-group-a-");
  const groupB = tempDir("m2e-group-b-");
  try {
    const stdout = [
      `group.example.a\t${groupA}`,
      `group.example.b ${groupB}`,
    ].join("\n");
    const execFn = execResult(stdout);
    assert.equal(
      await resolveIosAppGroupContainer(DEVICE, BUNDLE, "group.example.b", execFn),
      groupB,
    );
    assert.equal(
      await resolveIosAppGroupContainer(DEVICE, BUNDLE, undefined, execFn),
      groupA,
    );
    await assert.rejects(
      resolveIosAppGroupContainer(DEVICE, BUNDLE, "group.example.missing", execFn),
      /was not found/,
    );
  } finally {
    rmSync(groupA, { recursive: true, force: true });
    rmSync(groupB, { recursive: true, force: true });
  }
});

test("resolveIosAppGroupContainer throws on non-zero exit and empty output", async () => {
  await assert.rejects(
    resolveIosAppGroupContainer(DEVICE, BUNDLE, undefined, execResult("", 1, "no device")),
    /no device/,
  );
  await assert.rejects(
    resolveIosAppGroupContainer(DEVICE, BUNDLE, undefined, execResult("   ")),
    /No container path resolved/,
  );
});

test("stageFilesIntoIosContainer copies files into the data container", async () => {
  const root = tempDir("m2e-data-");
  const sourceDir = tempDir("m2e-source-");
  try {
    const source = path.join(sourceDir, "fixture.json");
    writeFileSync(source, '{"ok":true}');
    const execFn = execResult(`${root}\n`);
    const result = await stageFilesIntoIosContainer({
      deviceId: DEVICE,
      bundleId: BUNDLE,
      files: [
        { sourcePath: source, relativeDestPath: "nested/fixture.json" },
      ],
      execFn,
    });
    assert.equal(result.containerRoot, root);
    assert.deepEqual(result.stagedPaths, [path.join(root, "nested/fixture.json")]);
    assert.equal(readFileSync(result.stagedPaths[0]!, "utf8"), '{"ok":true}');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
  }
});

test("stageFilesIntoIosContainer resolves a groups container", async () => {
  const root = tempDir("m2e-group-stage-");
  const sourceDir = tempDir("m2e-source-");
  try {
    const source = path.join(sourceDir, "attachment.txt");
    writeFileSync(source, "hello");
    const execFn = execResult(`group.example.shared\t${root}`);
    const result = await stageFilesIntoIosContainer({
      deviceId: DEVICE,
      bundleId: BUNDLE,
      containerType: "groups",
      groupId: "group.example.shared",
      files: [{ sourcePath: source, relativeDestPath: "attachment.txt" }],
      execFn,
    });
    assert.equal(result.containerRoot, root);
    assert.equal(readFileSync(result.stagedPaths[0]!, "utf8"), "hello");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
  }
});

test("stageFilesIntoIosContainer rejects escaping relative paths", async () => {
  const root = tempDir("m2e-data-");
  const sourceDir = tempDir("m2e-source-");
  try {
    const source = path.join(sourceDir, "fixture.txt");
    writeFileSync(source, "data");
    const execFn = execResult(root);
    for (const relativeDestPath of ["", "/tmp/absolute.txt", "../escape.txt", "nested/../../escape.txt"]) {
      await assert.rejects(
        stageFilesIntoIosContainer({
          deviceId: DEVICE,
          bundleId: BUNDLE,
          files: [{ sourcePath: source, relativeDestPath }],
          execFn,
        }),
        /relativeDestPath/,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
  }
});

test("addMediaToIosSimulator validates and forwards media paths", async () => {
  let captured: string[] = [];
  const execFn: IosSimctlExecFn = async (_command, args) => {
    captured = args;
    return { stdout: "", exitCode: 0 };
  };
  const result = await addMediaToIosSimulator({
    deviceId: DEVICE,
    mediaPaths: ["/tmp/one.png", "/tmp/two.mp4"],
    execFn,
  });
  assert.equal(result.addedCount, 2);
  assert.deepEqual(result.command, [
    "xcrun", "simctl", "addmedia", DEVICE, "/tmp/one.png", "/tmp/two.mp4",
  ]);
  assert.deepEqual(captured, result.command.slice(1));
  await assert.rejects(
    addMediaToIosSimulator({ deviceId: DEVICE, mediaPaths: [], execFn }),
    /at least one path/,
  );
  await assert.rejects(
    addMediaToIosSimulator({
      deviceId: DEVICE,
      mediaPaths: ["/tmp/one.png"],
      execFn: execResult("", 1, "media failed"),
    }),
    /media failed/,
  );
});

test("openIosDeepLink validates the scheme and forwards the URL", async () => {
  let captured: string[] = [];
  const execFn: IosSimctlExecFn = async (_command, args) => {
    captured = args;
    return { stdout: "", exitCode: 0 };
  };
  const result = await openIosDeepLink({
    deviceId: DEVICE,
    url: "sampleapp://seeded?screen=home",
    execFn,
  });
  assert.deepEqual(result.command, [
    "xcrun", "simctl", "openurl", DEVICE, "sampleapp://seeded?screen=home",
  ]);
  assert.deepEqual(captured, result.command.slice(1));
  await assert.rejects(
    openIosDeepLink({ deviceId: DEVICE, url: "not-a-url", execFn }),
    /Invalid deep link URL/,
  );
  await assert.rejects(
    openIosDeepLink({
      deviceId: DEVICE,
      url: "sampleapp://x",
      execFn: execResult("", 1, "open failed"),
    }),
    /open failed/,
  );
});

test("setIosSimulatorPermission validates input and forwards the privacy command", async () => {
  let captured: string[] = [];
  const execFn: IosSimctlExecFn = async (_command, args) => {
    captured = args;
    return { stdout: "", exitCode: 0 };
  };
  const result = await setIosSimulatorPermission({
    deviceId: DEVICE,
    bundleId: BUNDLE,
    service: "photos",
    action: "grant",
    execFn,
  });
  assert.equal(result.action, "grant");
  assert.deepEqual(result.command, [
    "xcrun", "simctl", "privacy", DEVICE, "grant", "photos", BUNDLE,
  ]);
  assert.deepEqual(captured, result.command.slice(1));
  await assert.rejects(
    setIosSimulatorPermission({
      deviceId: DEVICE, bundleId: BUNDLE, service: "photos", action: "deny" as never, execFn,
    }),
    /Invalid privacy action/,
  );
  await assert.rejects(
    setIosSimulatorPermission({
      deviceId: DEVICE, bundleId: BUNDLE, service: "", action: "grant", execFn,
    }),
    /must be non-empty/,
  );
});
