#!/usr/bin/env node

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const UNIFIED_SUBCOMMANDS = new Set([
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
]);

export function resolvePackageVersion(repoRoot = resolveRepoRoot()) {
  try {
    const pkg = JSON.parse(
      readFileSync(path.join(repoRoot, "packages/mcp-server/package.json"), "utf8"),
    );
    return typeof pkg.version === "string" && pkg.version.trim() ? pkg.version : "unknown";
  } catch {
    return "unknown";
  }
}

function resolveRepoRoot() {
  const currentFile = fileURLToPath(import.meta.url);
  return path.resolve(path.dirname(currentFile), "../../..");
}

function printHelp() {
  console.log("mobile-e2e-mcp");
  console.log("Usage: mobile-e2e-mcp [command] [options]");
  console.log("Commands:");
  console.log("  stdio [--toolset minimal|core|full] Start MCP stdio server (default: minimal, 6 gateway tools; core=21, full=69)");
  console.log("  doctor [--json]             Check local Android/iOS tools and devices");
  console.log("  init [options]              Scaffold .e2e/config.yaml in current directory");
  console.log("  explore [options]           Run automatic app exploration");
  console.log("  run [flowPath] [options]    Run a flow inside a governed session");
  console.log("  capture [options]           Directed UI capture (screenshots, UI trees, audit)");
  console.log("  audit [options]             Governed UI-surface audit with baseline gating");
  console.log("  diff <baseDir> <headDir>    Diff two Explorer/capture/matrix runs");
  console.log("  verify [options]            Flows + audit + bounded Explorer unified report");
  console.log("  prune [options]             Prune stale run artifacts");
  console.log("  setup-agent [options]       Install MCP config + workflow guidance for an AI client");
  console.log("  verify-mobile-change        Run one-command mobile change verification");
  console.log("Examples:");
  console.log("  mobile-e2e-mcp stdio --toolset full");
  console.log("  mobile-e2e-mcp doctor");
  console.log("  mobile-e2e-mcp init --platform ios --app-id com.example.app --no-prompt");
  console.log("  mobile-e2e-mcp verify-mobile-change --live --run-id=my-run");
  console.log("  mobile-e2e-mcp --describe-capabilities --platform ios --runner-profile phase1");
  console.log("Pass-through: forwards legacy tool flags to @shenyuexin/mobile-e2e-mcp dev CLI.");
}

export function buildMobileChangeVerifyCommand(repoRoot, args) {
  return {
    command: "pnpm",
    args: [
      "--dir",
      repoRoot,
      "exec",
      "tsx",
      "scripts/showcase/mobile-change-one-command.ts",
      ...args,
    ],
  };
}

export function buildUnifiedEntryCommand(repoRoot, args) {
  return {
    command: "pnpm",
    args: [
      "--dir",
      repoRoot,
      "--filter",
      "@shenyuexin/mobile-e2e-mcp",
      "exec",
      "tsx",
      "src/bin-stdio.ts",
      ...args,
    ],
  };
}

function buildPassThroughCommand(repoRoot, args) {
  return {
    command: "pnpm",
    args: ["--dir", repoRoot, "--filter", "@shenyuexin/mobile-e2e-mcp", "dev", "--", ...args],
  };
}

async function runCommand(invocation) {
  await new Promise((resolve, reject) => {
    const child = spawn(invocation.command, invocation.args, { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (signal) {
        process.kill(process.pid, signal);
        return;
      }
      process.exitCode = code ?? 1;
      resolve(undefined);
    });
  });
}

export async function main(argv = process.argv.slice(2)) {
  const first = argv[0];
  if (argv.length === 0 || first === "--help" || first === "-h") {
    printHelp();
    return;
  }

  if (first === "--version" || first === "-v") {
    console.log(resolvePackageVersion());
    return;
  }

  const repoRoot = resolveRepoRoot();
  let invocation;
  if (first === "verify-mobile-change") {
    invocation = buildMobileChangeVerifyCommand(repoRoot, argv.slice(1));
  } else if (UNIFIED_SUBCOMMANDS.has(first) || first === "--toolset" || first.startsWith("--toolset=")) {
    invocation = buildUnifiedEntryCommand(repoRoot, argv);
  } else {
    invocation = buildPassThroughCommand(repoRoot, argv);
  }
  await runCommand(invocation);
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exitCode = 1;
  });
}
