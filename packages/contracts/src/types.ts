/**
 * Contract type barrel.
 *
 * Domain types live in cohesive modules under ./types/ (platform, core,
 * session, ui, gesture, audit, diagnostics, capabilities, recording, flow, vision).
 * This file re-exports every symbol so existing `from "./types.js"` and
 * package-root imports keep working unchanged.
 */
export * from "./types/platform.js";
export * from "./types/core.js";
export * from "./types/session.js";
export * from "./types/ui.js";
export * from "./types/gesture.js";
export * from "./types/audit.js";
export * from "./types/diagnostics.js";
export * from "./types/capabilities.js";
export * from "./types/recording.js";
export * from "./types/flow.js";
export * from "./types/vision.js";
export * from "./types/decision.js";
