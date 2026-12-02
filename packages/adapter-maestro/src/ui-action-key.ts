import type {
  DesktopKeyModifier,
  PressKeyData,
  PressKeyInput,
  ToolResult,
} from "@mobile-e2e-mcp/contracts";
import { assertNever, REASON_CODES, type ReasonCode } from "@mobile-e2e-mcp/contracts";
import {
  buildMacosAxHelperDryRunCommand,
  macosPressKey,
} from "./macos-ax-helper-runtime.js";
import { resolveRepoPath } from "./harness-config.js";
import { resolveMacosAppId } from "./ui-runtime-macos.js";

const CANONICAL_KEYS = new Set([
  "space", "return", "enter", "escape", "tab", "delete", "forward_delete",
  "up", "down", "left", "right", "home", "end", "page_up", "page_down",
  "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10", "f11", "f12",
  ..."abcdefghijklmnopqrstuvwxyz".split(""),
  ..."0123456789".split(""),
  "+", "-", "=", "[", "]", "\\", ";", "'", ",", ".", "/", "`",
]);

/** Unambiguous key-name aliases accepted from both `key` and the last combo token. */
const KEY_ALIASES: Record<string, string> = {
  esc: "escape",
  backspace: "delete",
  del: "delete",
  spacebar: "space",
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  pageup: "page_up",
  pagedown: "page_down",
  forwarddelete: "forward_delete",
};

function canonicalKeyToken(token: string): string {
  return KEY_ALIASES[token] ?? token;
}

const MODIFIER_ALIASES: Record<string, DesktopKeyModifier> = {
  cmd: "cmd",
  command: "cmd",
  shift: "shift",
  alt: "alt",
  option: "alt",
  ctrl: "ctrl",
  control: "ctrl",
};

export interface ParsedDesktopKey {
  key: string;
  modifiers: DesktopKeyModifier[];
  repeat: number;
}

/** Parse either `combo: "cmd+shift+r"` or `key` + `modifiers`. */
export function parseDesktopKeyPress(input: {
  key?: string;
  combo?: string;
  modifiers?: DesktopKeyModifier[];
  repeat?: number;
}): { ok: true; value: ParsedDesktopKey } | { ok: false; error: string } {
  let key = canonicalKeyToken(input.key?.trim().toLowerCase() ?? "");
  let modifiers: DesktopKeyModifier[] = [];

  if (input.combo?.trim()) {
    const tokens = input.combo.trim().toLowerCase().split("+");
    let last = tokens.pop() ?? "";
    // "cmd++" / "alt++" encode a literal plus key.
    if (last === "" && tokens.length > 0) {
      last = "+";
      tokens.pop();
    }
    key = canonicalKeyToken(last);
    for (const token of tokens) {
      const modifier = MODIFIER_ALIASES[token];
      if (!modifier) {
        return { ok: false, error: `Unknown modifier '${token}' in combo '${input.combo}'.` };
      }
      modifiers.push(modifier);
    }
  }

  for (const modifier of input.modifiers ?? []) {
    const normalized = MODIFIER_ALIASES[modifier];
    if (!normalized) {
      return { ok: false, error: `Unknown modifier '${modifier}'.` };
    }
    if (!modifiers.includes(normalized)) {
      modifiers.push(normalized);
    }
  }

  if (!CANONICAL_KEYS.has(key)) {
    return { ok: false, error: `Unknown canonical key '${key || "(empty)"}'.` };
  }
  const repeat = typeof input.repeat === "number" && Number.isFinite(input.repeat)
    ? Math.floor(input.repeat)
    : 1;
  if (repeat < 1 || repeat > 20) {
    return { ok: false, error: "repeat must be between 1 and 20." };
  }
  return { ok: true, value: { key, modifiers, repeat } };
}

export async function pressKeyWithMaestroTool(
  input: PressKeyInput,
): Promise<ToolResult<PressKeyData>> {
  const startTime = Date.now();
  const parsed = parseDesktopKeyPress(input);
  const runnerProfile = input.runnerProfile ?? "phase1";
  const baseData: PressKeyData = {
    dryRun: Boolean(input.dryRun),
    runnerProfile,
    key: parsed.ok ? parsed.value.key : "",
    modifiers: parsed.ok ? parsed.value.modifiers : [],
    repeat: parsed.ok ? parsed.value.repeat : 1,
    command: [],
    exitCode: null,
    supportLevel: "partial",
  };
  const failure = (reasonCode: ReasonCode, data: PressKeyData, suggestions: string[]): ToolResult<PressKeyData> => ({
    status: "failed",
    reasonCode,
    sessionId: input.sessionId,
    durationMs: Date.now() - startTime,
    attempts: 1,
    artifacts: [],
    data,
    nextSuggestions: suggestions,
  });

  if (!parsed.ok) {
    return failure(REASON_CODES.configurationError, baseData, [parsed.error]);
  }
  if (!input.platform) {
    return failure(REASON_CODES.configurationError, baseData, [
      "Provide platform explicitly, or call press_key with an active sessionId so MCP can resolve it.",
    ]);
  }

  switch (input.platform) {
    case "macos": {
      const repoRoot = resolveRepoPath();
      const appId = await resolveMacosAppId(repoRoot, input.sessionId, input.appId);
      if (!appId) {
        return failure(REASON_CODES.configurationError, baseData, [
          "Pass an explicit appId (bundle id) so press_key can verify the target app is frontmost.",
        ]);
      }
      const commandArgs = [
        "press-key",
        "--bundle-id", appId,
        "--key", parsed.value.key,
        ...(parsed.value.modifiers.length > 0 ? ["--modifiers", parsed.value.modifiers.join(",")] : []),
        "--repeat", String(parsed.value.repeat),
      ];
      if (input.dryRun) {
        return {
          status: "success",
          reasonCode: REASON_CODES.ok,
          sessionId: input.sessionId,
          durationMs: Date.now() - startTime,
          attempts: 1,
          artifacts: [],
          data: {
            ...baseData,
            dryRun: true,
            runnerProfile: "native_macos",
            command: buildMacosAxHelperDryRunCommand(commandArgs),
            exitCode: 0,
          },
          nextSuggestions: ["Run without dryRun to dispatch the native key event."],
        };
      }
      try {
        const invocation = await macosPressKey(repoRoot, {
          bundleId: appId,
          key: parsed.value.key,
          modifiers: parsed.value.modifiers,
          repeat: parsed.value.repeat,
        });
        return {
          status: "success",
          reasonCode: REASON_CODES.ok,
          sessionId: input.sessionId,
          durationMs: Date.now() - startTime,
          attempts: 1,
          artifacts: [],
          data: {
            ...baseData,
            runnerProfile: "native_macos",
            command: invocation.command,
            exitCode: invocation.exitCode,
          },
          nextSuggestions: [],
        };
      } catch (error) {
        const helperError = error as { errorCode?: string; message?: string };
        const focusMismatch = helperError.errorCode === "FOCUS_MISMATCH";
        return failure(
          focusMismatch ? REASON_CODES.actionFocusFailed : REASON_CODES.deviceUnavailable,
          { ...baseData, runnerProfile: "native_macos" },
          [helperError.message ?? "macOS press-key failed."],
        );
      }
    }
    case "android":
    case "ios":
      return failure(REASON_CODES.unsupportedOperation, baseData, [
        `press_key is desktop-only in Phase 1; platform '${input.platform}' has no deterministic canonical key mapping.`,
      ]);
    default:
      return assertNever(input.platform, "pressKeyWithMaestroTool");
  }
}
