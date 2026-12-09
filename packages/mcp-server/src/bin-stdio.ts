#!/usr/bin/env node

import process from "node:process";
import { forceCleanupAllRuntimeResourcesSync } from "@mobile-e2e-mcp/adapter-maestro";
import { runUnifiedCli } from "./cli/unified-cli.js";
import { installRuntimeSignalCleanupHandlers } from "./runtime-signal-cleanup.js";

installRuntimeSignalCleanupHandlers();

const cliArgs = process.argv.slice(2);
const isLongLivedStdioServer =
  cliArgs.length === 0 ||
  (cliArgs[0] === "stdio" && !cliArgs.includes("--help") && !cliArgs.includes("-h")) ||
  (cliArgs[0] === "--toolset" && cliArgs.length <= 2) ||
  (cliArgs[0]?.startsWith("--toolset=") === true && cliArgs.length === 1);

function cleanupOneShotRuntime(): void {
  if (isLongLivedStdioServer) {
    return;
  }
  try {
    forceCleanupAllRuntimeResourcesSync();
  } catch {
    // Best-effort cleanup for pooled child workers after one-shot CLI completion.
  }
}

runUnifiedCli(cliArgs)
  .then((exitCode) => {
    cleanupOneShotRuntime();
    if (exitCode !== 0) {
      process.exitCode = exitCode;
    }
  })
  .catch((error: unknown) => {
    cleanupOneShotRuntime();
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
