import type { PressKeyData, PressKeyInput, ToolResult } from "@mobile-e2e-mcp/contracts";
import { pressKeyWithMaestro } from "@mobile-e2e-mcp/adapter-maestro";

export async function pressKey(input: PressKeyInput): Promise<ToolResult<PressKeyData>> {
  return pressKeyWithMaestro(input);
}
