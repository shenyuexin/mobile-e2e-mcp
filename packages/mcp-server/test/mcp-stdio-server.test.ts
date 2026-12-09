import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { installRuntimeSignalCleanupHandlers } from "../src/runtime-signal-cleanup.js";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function withMcpStdioClient<T>(
  options: { args?: string[]; env?: Record<string, string | undefined> },
  fn: (rpc: {
    send: (id: number, method: string, params: unknown) => Promise<any>;
  }) => Promise<T>,
): Promise<T> {
  const child = spawn(
    "pnpm",
    ["exec", "tsx", "src/mcp-stdio-server.ts", ...(options.args ?? [])],
    {
      cwd: packageRoot,
      env: { ...process.env, ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );

  let stdoutBuffer = "";
  const responses = new Map<number, unknown>();

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdoutBuffer += chunk;
    while (true) {
      const lineEnd = stdoutBuffer.indexOf("\n");
      if (lineEnd === -1) break;
      const line = stdoutBuffer.slice(0, lineEnd).trim();
      stdoutBuffer = stdoutBuffer.slice(lineEnd + 1);
      if (!line) continue;
      const parsed = JSON.parse(line) as { id?: number };
      if (typeof parsed.id === "number") responses.set(parsed.id, parsed);
    }
  });

  const stderrChunks: string[] = [];
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => stderrChunks.push(chunk));

  const waitFor = async (id: number): Promise<any> => {
    const started = Date.now();
    while (Date.now() - started < 15000) {
      if (responses.has(id)) return responses.get(id);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out waiting for MCP response id=${id}. stderr=${stderrChunks.join("")}`);
  };

  const send = async (id: number, method: string, params: unknown): Promise<any> => {
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    child.stdin.write(`${body}\n`);
    return waitFor(id);
  };

  try {
    const initResponse = await send(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    });
    assert.equal(initResponse?.error, undefined);
    assert.equal(initResponse?.result?.serverInfo?.name, "mobile-e2e-mcp");

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);
    return await fn({ send });
  } finally {
    child.kill("SIGTERM");
  }
}

test("mcp stdio entrypoint defaults to minimal gateway (6 tools), blocks direct internal tools, and dispatches gateway calls", async () => {
  await withMcpStdioClient({}, async ({ send }) => {
    const listResponse = await send(2, "tools/list", {});
    assert.equal(listResponse?.error, undefined);
    const tools = listResponse?.result?.tools as Array<{
      name: string;
      inputSchema: { properties?: Record<string, unknown> };
      annotations?: Record<string, unknown>;
    }>;
    assert.equal(Array.isArray(tools), true);
    assert.equal(tools.length, 6);
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ["device_session", "observe_ui", "act_ui", "run_workflow", "diagnose", "advanced_capability"],
    );
    assert.ok(
      JSON.stringify(tools).length < 6000,
      `minimal tools/list must stay under 6000 bytes, got ${JSON.stringify(tools).length}`,
    );
    for (const tool of tools) {
      assert.ok(tool.inputSchema.properties, `${tool.name} must expose a real inputSchema`);
      assert.equal(typeof tool.annotations?.readOnlyHint, "boolean");
      assert.equal(typeof tool.annotations?.destructiveHint, "boolean");
      assert.equal(typeof tool.annotations?.idempotentHint, "boolean");
      assert.equal(typeof tool.annotations?.openWorldHint, "boolean");
    }

    const callResponse = await send(3, "tools/call", {
      name: "device_session",
      arguments: { action: "doctor", platform: "android" },
    });
    assert.equal(callResponse?.error, undefined);
    assert.equal(typeof callResponse?.result?.structuredContent?.status, "string");
    assert.equal(
      callResponse?.result?.isError,
      callResponse?.result?.structuredContent?.status === "failed",
    );

    const blockedResponse = await send(4, "tools/call", {
      name: "collect_diagnostics",
      arguments: {
        sessionId: `mcp-stdio-blocked-${Date.now()}`,
        platform: "android",
      },
    });
    assert.equal(blockedResponse?.error, undefined);
    assert.equal(blockedResponse?.result?.isError, true);
    assert.equal(blockedResponse?.result?.structuredContent?.status, "failed");
    assert.equal(blockedResponse?.result?.structuredContent?.reasonCode, "UNSUPPORTED_OPERATION");
    assert.match(
      String(blockedResponse?.result?.structuredContent?.nextSuggestions?.[0] ?? ""),
      /advanced_capability/,
    );

    const invalidResponse = await send(5, "tools/call", {
      name: "observe_ui",
      arguments: {},
    });
    assert.equal(invalidResponse?.error, undefined);
    assert.equal(invalidResponse?.result?.isError, true);
    assert.equal(invalidResponse?.result?.structuredContent?.reasonCode, "CONFIGURATION_ERROR");
  });
});

test("mcp stdio entrypoint exposes core toolset (21 tools) with real schemas when requested", async () => {
  await withMcpStdioClient({ args: ["--toolset", "core"] }, async ({ send }) => {
    const listResponse = await send(2, "tools/list", {});
    const tools = listResponse?.result?.tools as Array<{
      name: string;
      inputSchema: { properties?: Record<string, unknown> };
      annotations?: Record<string, unknown>;
    }>;
    assert.equal(tools.length, 21);
    assert.equal(tools.some((tool) => tool.name === "describe_capabilities"), true);
    assert.equal(tools.some((tool) => tool.name === "collect_diagnostics"), false);
    const describe = tools.find((tool) => tool.name === "describe_capabilities");
    assert.ok(describe?.inputSchema.properties?.platform, "core schemas must be real, not bare objects");
    assert.equal(typeof describe?.annotations?.readOnlyHint, "boolean");
  });
});

test("mcp stdio entrypoint exposes all 69 tools with --toolset full", async () => {
  await withMcpStdioClient({ args: ["--toolset", "full"] }, async ({ send }) => {
    const listResponse = await send(2, "tools/list", {});
    const tools = listResponse?.result?.tools as Array<{ name: string }>;
    assert.equal(tools.length, 69);
    assert.equal(tools.some((tool) => tool.name === "collect_diagnostics"), true);
    assert.equal(tools.some((tool) => tool.name === "run_flow"), true);
  });
});

test("mcp stdio entrypoint exposes all 69 tools with MOBILE_E2E_TOOLSET=full", async () => {
  await withMcpStdioClient({ env: { MOBILE_E2E_TOOLSET: "full" } }, async ({ send }) => {
    const listResponse = await send(2, "tools/list", {});
    const tools = listResponse?.result?.tools as Array<{ name: string }>;
    assert.equal(tools.length, 69);
  });
});

test("installRuntimeSignalCleanupHandlers cleans up once and exits with 130/143", () => {
  for (const [signal, expectedCode] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
    const targetProcess = new EventEmitter();
    let cleanupCalls = 0;
    const exitCodes: number[] = [];
    const uninstall = installRuntimeSignalCleanupHandlers({
      targetProcess,
      cleanup: () => {
        cleanupCalls += 1;
      },
      exit: (code) => {
        exitCodes.push(code);
      },
    });
    targetProcess.emit(signal);
    targetProcess.emit(signal);
    assert.equal(cleanupCalls, 1);
    assert.deepEqual(exitCodes, [expectedCode]);
    uninstall();
  }
});

async function assertDirectEntrypointSignalExit(
  entrypointRelPath: string,
  signal: "SIGINT" | "SIGTERM",
  expectedCode: number,
): Promise<void> {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", entrypointRelPath, "--toolset", "core"],
    {
      cwd: packageRoot,
      env: { ...process.env },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );

  let stdoutBuffer = "";
  let initResolved = false;
  const stderrChunks: string[] = [];
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => stderrChunks.push(chunk));

  const waitInit = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for initialize from ${entrypointRelPath}. stderr=${stderrChunks.join("")}`));
    }, 15_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutBuffer += chunk;
      while (true) {
        const idx = stdoutBuffer.indexOf("\n");
        if (idx === -1) break;
        const line = stdoutBuffer.slice(0, idx).trim();
        stdoutBuffer = stdoutBuffer.slice(idx + 1);
        if (!line) continue;
        const parsed = JSON.parse(line) as { id?: number; error?: unknown };
        if (parsed.id === 1) {
          clearTimeout(timer);
          initResolved = true;
          resolve();
          return;
        }
      }
    });
    child.once("exit", (code, sig) => {
      if (!initResolved) {
        clearTimeout(timer);
        reject(new Error(`${entrypointRelPath} exited early (code=${String(code)}, signal=${String(sig)}). stderr=${stderrChunks.join("")}`));
      }
    });
  });

  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "signal-test-client", version: "1.0.0" },
      },
    })}\n`,
  );
  await waitInit;

  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Timed out waiting for ${entrypointRelPath} exit after ${signal}`));
    }, 5_000);
    child.once("exit", (code, sig) => {
      clearTimeout(timer);
      resolve({ code, signal: sig });
    });
  });

  child.kill(signal);
  const exitResult = await exitPromise;
  assert.equal(exitResult.code, expectedCode, `Expected ${entrypointRelPath} to exit with ${expectedCode} on ${signal}, got code=${String(exitResult.code)}, signal=${String(exitResult.signal)}`);
  assert.equal(exitResult.signal, null);
}

test("mcp stdio entrypoints handle SIGTERM (143) and SIGINT (130) cleanly", async () => {
  await assertDirectEntrypointSignalExit("src/mcp-stdio-server.ts", "SIGTERM", 143);
  await assertDirectEntrypointSignalExit("src/bin-stdio.ts", "SIGINT", 130);
});
