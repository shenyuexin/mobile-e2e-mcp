import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  MINIMAL_GATEWAY_TOOL_NAMES,
  REASON_CODES,
  TOOLSET_NAMES,
  type ToolResult,
  type ToolSetName,
} from "@mobile-e2e-mcp/contracts";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { resolveMcpServerVersion } from "./constants/version.js";
import { dispatchGatewayTool } from "./gateway.js";
import { buildInternalToolCatalog, buildMcpToolList, createServer } from "./index.js";
import { installRuntimeSignalCleanupHandlers } from "./runtime-signal-cleanup.js";
import {
  GATEWAY_TOOL_SCHEMAS,
  INTERNAL_TOOL_SCHEMAS,
  isGatewayToolName,
  validateToolInput,
  type JsonSchemaObject,
} from "./tool-schemas.js";
import {
  buildToolsetDeniedResult,
  isToolEnabledInToolset,
  resolveMcpToolset,
} from "./toolsets.js";

export interface StartMcpStdioServerOptions {
  toolset?: ToolSetName;
  argv?: string[];
  env?: NodeJS.ProcessEnv;
}

function buildUnknownToolResult(toolName: string, sessionId?: string): ToolResult<{ toolName: string }> {
  return {
    status: "failed",
    reasonCode: REASON_CODES.configurationError,
    sessionId: sessionId ?? "unknown-tool",
    durationMs: 0,
    attempts: 1,
    artifacts: [],
    data: { toolName },
    nextSuggestions: [`Unknown tool: "${toolName}". Call tools/list to inspect available tools.`],
  };
}

function buildValidationErrorResult(
  toolName: string,
  sessionId: string | undefined,
  errors: string[],
): ToolResult<{ toolName: string; errors: string[] }> {
  return {
    status: "failed",
    reasonCode: REASON_CODES.configurationError,
    sessionId: sessionId ?? "validation",
    durationMs: 0,
    attempts: 1,
    artifacts: [],
    data: { toolName, errors },
    nextSuggestions: errors.map((error) => `Fix argument: ${error}`),
  };
}

function schemaForTool(name: string): JsonSchemaObject | undefined {
  if (isGatewayToolName(name)) {
    return GATEWAY_TOOL_SCHEMAS[name];
  }
  return (INTERNAL_TOOL_SCHEMAS as Record<string, JsonSchemaObject>)[name];
}

export async function startMcpStdioServer(options: StartMcpStdioServerOptions = {}): Promise<void> {
  const resolution = options.toolset
    ? { toolset: options.toolset, remainingArgs: [], source: "flag" as const, error: undefined }
    : resolveMcpToolset(options.argv ?? process.argv.slice(2), options.env ?? process.env);

  if (resolution.error) {
    process.stderr.write(`${resolution.error}\n`);
    process.exitCode = 2;
    return;
  }

  const activeToolset = resolution.toolset;
  const runtime = createServer();
  const knownTools = new Set<string>(runtime.listTools());
  const gatewayTools = new Set<string>(MINIMAL_GATEWAY_TOOL_NAMES);
  const internalCatalog = buildInternalToolCatalog();
  const server = new Server(
    {
      name: "mobile-e2e-mcp",
      version: resolveMcpServerVersion(),
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = buildMcpToolList(activeToolset).map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: tool.annotations,
    }));
    return { tools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    const sessionId = typeof args.sessionId === "string" ? args.sessionId : undefined;

    let result: ToolResult<unknown>;
    if (activeToolset === TOOLSET_NAMES.minimal && gatewayTools.has(name)) {
      const validation = validateToolInput(
        GATEWAY_TOOL_SCHEMAS[name as keyof typeof GATEWAY_TOOL_SCHEMAS],
        args,
      );
      result = validation.valid
        ? await dispatchGatewayTool(
            runtime,
            name as keyof typeof GATEWAY_TOOL_SCHEMAS,
            args,
            internalCatalog,
          )
        : buildValidationErrorResult(name, sessionId, validation.errors);
    } else if (!knownTools.has(name)) {
      result = buildUnknownToolResult(name, sessionId);
    } else if (!isToolEnabledInToolset(name, activeToolset)) {
      result = buildToolsetDeniedResult(name, activeToolset, sessionId);
    } else {
      const schema = schemaForTool(name);
      const validation = schema ? validateToolInput(schema, args) : { valid: true, errors: [] };
      result = validation.valid
        ? await runtime.invoke(name as never, args as never)
        : buildValidationErrorResult(name, sessionId, validation.errors);
    }

    const payload = JSON.stringify(result, null, 2);
    return {
      content: [
        {
          type: "text",
          text: payload,
        },
      ],
      structuredContent: result as unknown as Record<string, unknown>,
      isError: result.status === "failed",
    };
  });

  installRuntimeSignalCleanupHandlers();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const currentScriptPath = process.argv[1] ?? "";
const isDirectMcpStdioScript = [
  "mcp-stdio-server.ts",
  "mcp-stdio-server.js",
  "mcp-stdio-server.cjs",
].includes(path.basename(currentScriptPath));
const isEntrypoint = currentScriptPath
  ? fileURLToPath(import.meta.url) === currentScriptPath && isDirectMcpStdioScript
  : false;

if (isEntrypoint) {
  startMcpStdioServer().catch((error: unknown) => {
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
