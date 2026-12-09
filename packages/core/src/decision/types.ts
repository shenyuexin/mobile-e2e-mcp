import type { DecisionRequest, DecisionResponse } from "@mobile-e2e-mcp/contracts";

/** Control-plane System-1 multimodal decision engine SPI. */
export interface DecisionEngineProvider {
  readonly providerName: string;
  readonly engineName: string;
  readonly model: string;
  readonly supportsNativeVideo?: boolean;
  readonly supportsImages?: boolean;
  readonly maxQuestionsPerRequest?: number;
  decide(request: DecisionRequest): Promise<DecisionResponse>;
}

export type DecisionProviderErrorCode =
  | "provider_not_configured"
  | "timeout"
  | "http_error"
  | "invalid_response"
  | "execution_failed";

export class DecisionProviderError extends Error {
  readonly code: DecisionProviderErrorCode;
  readonly cause?: unknown;

  constructor(code: DecisionProviderErrorCode, message: string, cause?: unknown) {
    super(message);
    this.name = "DecisionProviderError";
    this.code = code;
    this.cause = cause;
  }
}

export type DecisionFetchFn = (url: string, init: RequestInit) => Promise<Response>;
