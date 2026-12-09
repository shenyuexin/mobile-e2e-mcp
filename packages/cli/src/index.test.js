import assert from "node:assert/strict";
import test from "node:test";

test("verify-mobile-change subcommand forwards to the one-command verifier", async () => {
  const { buildMobileChangeVerifyCommand } = await import("./index.js");

  const invocation = buildMobileChangeVerifyCommand("/repo", ["--live", "--run-id=abc"]);

  assert.equal(invocation.command, "pnpm");
  assert.deepEqual(invocation.args, [
    "--dir",
    "/repo",
    "exec",
    "tsx",
    "scripts/showcase/mobile-change-one-command.ts",
    "--live",
    "--run-id=abc",
  ]);
});

test("unified subcommands route to bin-stdio entrypoint", async () => {
  const { buildUnifiedEntryCommand } = await import("./index.js");

  for (const subcommand of [
    "stdio",
    "doctor",
    "init",
    "explore",
    "run",
    "capture",
    "audit",
    "diff",
    "verify",
    "prune",
    "setup-agent",
  ]) {
    const invocation = buildUnifiedEntryCommand("/repo", [subcommand, "--help"]);
    assert.equal(invocation.command, "pnpm");
    assert.deepEqual(invocation.args, [
      "--dir",
      "/repo",
      "--filter",
      "@shenyuexin/mobile-e2e-mcp",
      "exec",
      "tsx",
      "src/bin-stdio.ts",
      subcommand,
      "--help",
    ]);
  }
});

test("--version reads the mcp-server package version dynamically", async () => {
  const { resolvePackageVersion } = await import("./index.js");
  const version = resolvePackageVersion();
  assert.notEqual(version, "0.0.0");
  assert.match(version, /^\d+\.\d+\.\d+/);
});

test("--help reflects minimal default toolset and all unified commands", async () => {
  const { spawn } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const entry = fileURLToPath(new URL("./index.js", import.meta.url));
  const output = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, "--help"], { stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    child.stdout.on("data", (chunk) => { text += chunk.toString(); });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve(text) : reject(new Error(`exit ${code}`))));
  });
  assert.match(output, /minimal\|core\|full/);
  assert.match(output, /default: minimal, 6 gateway tools/);
  assert.doesNotMatch(output, /18 tools/);
  for (const command of ["capture", "audit", "diff", "verify", "prune", "setup-agent"]) {
    assert.match(output, new RegExp(command));
  }
});
