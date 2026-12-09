import path from "node:path";
import { isDarwinHost, resolveExecutable } from "./host-runtime.js";

const PREFERRED_IDB_CLI_PATHS = [
  path.join(process.env.HOME ?? "", "Library", "Python", "3.9", "bin", "idb"),
  "/opt/homebrew/bin/idb",
  "/usr/local/bin/idb",
];

const PREFERRED_IDB_COMPANION_PATHS = [
  "/opt/homebrew/bin/idb_companion",
  "/usr/local/bin/idb_companion",
];

const PREFERRED_TRACE_PROCESSOR_PATHS = [
  path.join(process.env.HOME ?? "", ".local", "bin", "trace_processor"),
  "/opt/homebrew/bin/trace_processor",
  "/usr/local/bin/trace_processor",
];

export interface OcrHostSupportSummary {
  supported: boolean;
  defaultProvider?: string;
  configuredProviders: string[];
  tesseractAvailable?: boolean;
}

export function resolveIdbCliPath(): string | undefined {
  return resolveExecutable({
    configuredValue: process.env.IDB_CLI_PATH,
    fallbackExecutableName: "idb",
    preferredPaths: PREFERRED_IDB_CLI_PATHS,
    configuredLabel: "IDB_CLI_PATH",
  });
}

export function resolveIdbCompanionPath(): string | undefined {
  return resolveExecutable({
    configuredValue: process.env.IDB_COMPANION_PATH,
    fallbackExecutableName: "idb_companion",
    preferredPaths: PREFERRED_IDB_COMPANION_PATHS,
    configuredLabel: "IDB_COMPANION_PATH",
  });
}

export function resolveTraceProcessorPath(): string | undefined {
  return resolveExecutable({
    configuredValue: process.env.TRACE_PROCESSOR_PATH,
    fallbackExecutableName: "trace_processor",
    preferredPaths: PREFERRED_TRACE_PROCESSOR_PATHS,
    configuredLabel: "TRACE_PROCESSOR_PATH",
  });
}

const PREFERRED_TESSERACT_PATHS = [
  "/opt/homebrew/bin/tesseract",
  "/usr/local/bin/tesseract",
  "/usr/bin/tesseract",
];

export function resolveTesseractCliPath(): string | undefined {
  try {
    return resolveExecutable({
      configuredValue: process.env.TESSERACT_PATH,
      fallbackExecutableName: "tesseract",
      preferredPaths: PREFERRED_TESSERACT_PATHS,
      configuredLabel: "TESSERACT_PATH",
    });
  } catch {
    return undefined;
  }
}

export function buildOcrHostSupportSummary(): OcrHostSupportSummary {
  const darwin = isDarwinHost();
  const tesseractAvailable = Boolean(resolveTesseractCliPath());
  const forceTesseract = process.env.M2E_OCR_PROVIDER?.trim().toLowerCase() === "tesseract";
  const configuredProviders: string[] = [
    ...(darwin ? ["mac-vision"] : []),
    ...(tesseractAvailable ? ["tesseract-cli"] : []),
  ];
  const defaultProvider =
    forceTesseract && tesseractAvailable
      ? "tesseract-cli"
      : darwin
        ? "mac-vision"
        : tesseractAvailable
          ? "tesseract-cli"
          : undefined;
  return {
    supported: configuredProviders.length > 0,
    defaultProvider,
    configuredProviders,
    tesseractAvailable,
  };
}
