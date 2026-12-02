import assert from "node:assert/strict";
import test from "node:test";
import { WdaRealDeviceBackend } from "../src/ios-backend-wda.ts";
import {
  buildWdaDragActionsPayload,
  buildWdaDrawActionsPayload,
  buildWdaMultiTouchActionsPayload,
} from "../src/ios-backend-wda.ts";
import { performGestureWithMaestroTool } from "../src/ui-action-gesture.ts";

const PHYSICAL_UDID = "00008110-001234567890001E";

function actionsOf(payload: { actions: Array<{ actions: unknown[] }> }, index = 0): unknown[] {
  return payload.actions[index]!.actions;
}

test("draw payload uses per-segment durations and a closing segment", () => {
  const payload = buildWdaDrawActionsPayload({
    points: [
      { x: 10, y: 10 },
      { x: 40, y: 20 },
      { x: 80, y: 30 },
    ],
    segmentDurationsMs: [75, 105],
    durationMs: 180,
    close: true,
    preDelayMs: 50,
    postDelayMs: 60,
  });
  assert.equal(payload.actions.length, 1);
  assert.equal(payload.actions[0]!.id, "finger1");
  assert.deepEqual(payload.actions[0]!.parameters, { pointerType: "touch" });
  assert.deepEqual(actionsOf(payload), [
    { type: "pause", duration: 50 },
    { type: "pointerMove", duration: 0, x: 10, y: 10, origin: "viewport" },
    { type: "pointerDown", button: 0 },
    { type: "pointerMove", duration: 75, x: 40, y: 20, origin: "viewport" },
    { type: "pointerMove", duration: 105, x: 80, y: 30, origin: "viewport" },
    { type: "pointerMove", duration: 60, x: 10, y: 10, origin: "viewport" },
    { type: "pointerUp", button: 0 },
    { type: "pause", duration: 60 },
  ]);
});

test("draw payload falls back to even segment durations", () => {
  const payload = buildWdaDrawActionsPayload({
    points: [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
    ],
    durationMs: 600,
  });
  assert.deepEqual(actionsOf(payload).slice(2, 5), [
    { type: "pointerMove", duration: 300, x: 10, y: 0, origin: "viewport" },
    { type: "pointerMove", duration: 300, x: 20, y: 0, origin: "viewport" },
    { type: "pointerUp", button: 0 },
  ]);
});

test("drag payload interpolates steps and honors holdMs", () => {
  const payload = buildWdaDragActionsPayload({
    start: { x: 0, y: 0 },
    end: { x: 100, y: 100 },
    durationMs: 100,
    steps: 2,
    holdMs: 30,
    preDelayMs: 10,
  });
  assert.deepEqual(actionsOf(payload), [
    { type: "pause", duration: 10 },
    { type: "pointerMove", duration: 0, x: 0, y: 0, origin: "viewport" },
    { type: "pointerDown", button: 0 },
    { type: "pause", duration: 30 },
    { type: "pointerMove", duration: 50, x: 50, y: 50, origin: "viewport" },
    { type: "pointerMove", duration: 50, x: 100, y: 100, origin: "viewport" },
    { type: "pointerUp", button: 0 },
  ]);
});

test("pinch payload moves two touch pointers symmetrically", () => {
  const payload = buildWdaMultiTouchActionsPayload({
    type: "pinch",
    scale: 2,
    center: { x: 200, y: 400 },
    radius: 50,
    durationMs: 300,
  });
  assert.deepEqual(payload.actions.map((p) => p.id), ["finger1", "finger2"]);
  assert.deepEqual(actionsOf(payload, 0), [
    { type: "pointerMove", duration: 0, x: 150, y: 400, origin: "viewport" },
    { type: "pointerDown", button: 0 },
    { type: "pointerMove", duration: 300, x: 100, y: 400, origin: "viewport" },
    { type: "pointerUp", button: 0 },
  ]);
  assert.deepEqual(actionsOf(payload, 1), [
    { type: "pointerMove", duration: 0, x: 250, y: 400, origin: "viewport" },
    { type: "pointerDown", button: 0 },
    { type: "pointerMove", duration: 300, x: 300, y: 400, origin: "viewport" },
    { type: "pointerUp", button: 0 },
  ]);

  const tiny = buildWdaMultiTouchActionsPayload({
    type: "pinch",
    scale: 0.01,
    radius: 50,
    durationMs: 100,
  });
  assert.deepEqual(actionsOf(tiny, 0)[2], {
    type: "pointerMove", duration: 100, x: 190, y: 400, origin: "viewport",
  });
});

test("double_tap payload taps twice with an interval pause", () => {
  const payload = buildWdaMultiTouchActionsPayload({
    type: "double_tap",
    point: { x: 50, y: 60 },
    intervalMs: 120,
  });
  assert.deepEqual(actionsOf(payload), [
    { type: "pointerMove", duration: 0, x: 50, y: 60, origin: "viewport" },
    { type: "pointerDown", button: 0 },
    { type: "pointerUp", button: 0 },
    { type: "pause", duration: 120 },
    { type: "pointerMove", duration: 0, x: 50, y: 60, origin: "viewport" },
    { type: "pointerDown", button: 0 },
    { type: "pointerUp", button: 0 },
  ]);
});

test("two_finger_tap payload taps both points simultaneously", () => {
  const payload = buildWdaMultiTouchActionsPayload({
    type: "two_finger_tap",
    point1: { x: 10, y: 10 },
    point2: { x: 20, y: 20 },
  });
  assert.deepEqual(payload.actions.map((p) => p.id), ["finger1", "finger2"]);
  assert.deepEqual(actionsOf(payload, 0), [
    { type: "pointerMove", duration: 0, x: 10, y: 10, origin: "viewport" },
    { type: "pointerDown", button: 0 },
    { type: "pointerUp", button: 0 },
  ]);
  assert.deepEqual(actionsOf(payload, 1), [
    { type: "pointerMove", duration: 0, x: 20, y: 20, origin: "viewport" },
    { type: "pointerDown", button: 0 },
    { type: "pointerUp", button: 0 },
  ]);
});

test("WDA backend builds W3C action commands for all gesture kinds", () => {
  const backend = new WdaRealDeviceBackend();
  const draw = backend.buildDrawCommand(PHYSICAL_UDID, {
    points: [{ x: 1, y: 2 }, { x: 3, y: 4 }],
    durationMs: 100,
  });
  assert.equal(draw[0], "__wda_http__");
  assert.equal(draw[1], PHYSICAL_UDID);
  assert.equal(draw[2], "POST");
  assert.equal(draw[3], "/session/__auto__/actions");
  assert.deepEqual(JSON.parse(draw[4]!), buildWdaDrawActionsPayload({
    points: [{ x: 1, y: 2 }, { x: 3, y: 4 }],
    durationMs: 100,
  }));

  const drag = backend.buildDragCommand(PHYSICAL_UDID, {
    start: { x: 0, y: 0 }, end: { x: 10, y: 10 }, durationMs: 100,
  });
  assert.equal(drag[3], "/session/__auto__/actions");
  const multi = backend.buildMultiTouchGestureCommand(PHYSICAL_UDID, {
    type: "double_tap", point: { x: 5, y: 5 },
  });
  assert.equal(multi[3], "/session/__auto__/actions");
});

test("WDA batch builder accumulates sleep steps into stepDelaysMs", () => {
  const backend = new WdaRealDeviceBackend();
  const plan = backend.buildBatchGestureCommands(PHYSICAL_UDID, [
    { type: "sleep", durationMs: 100 },
    { type: "draw", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }], durationMs: 100 },
    { type: "sleep", durationMs: 50 },
    { type: "pinch", scale: 1.5, durationMs: 200 },
    { type: "sleep", durationMs: 25 },
  ]);
  assert.equal(plan.commands.length, 2);
  assert.deepEqual(plan.stepDelaysMs, [100, 75]);
  assert.equal(plan.commands[0]![3], "/session/__auto__/actions");
});

test("performGesture dry-run on a physical iOS device exposes W3C commands", async () => {
  const result = await performGestureWithMaestroTool({
    sessionId: "wda-dry-run",
    platform: "ios",
    deviceId: PHYSICAL_UDID,
    dryRun: true,
    gesture: {
      type: "draw",
      samples: [
        { x: 10, y: 10, tMs: 0 },
        { x: 40, y: 20, tMs: 75 },
      ],
    },
  });
  assert.equal(result.status, "success");
  assert.equal(result.data.backendId, "wda");
  assert.deepEqual(result.data.segmentDurationsMs, [75]);
  assert.equal(result.data.commandHistory[0]?.[3], "/session/__auto__/actions");
  const payload = JSON.parse(result.data.commandHistory[0]?.[4] ?? "{}");
  assert.equal(payload.actions[0].id, "finger1");
});

test("performGesture live resolves __auto__ WDA session before posting actions", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method?: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method });
    return {
      ok: true,
      status: 200,
      json: async () => ({ value: { sessionId: "SESSION-123" } }),
    } as Response;
  }) as typeof fetch;

  try {
    const result = await performGestureWithMaestroTool({
      sessionId: "wda-live",
      platform: "ios",
      deviceId: PHYSICAL_UDID,
      settleDelayMs: 0,
      gesture: {
        type: "draw",
        points: [{ x: 10, y: 10 }, { x: 40, y: 20 }],
        durationMs: 100,
      },
    });
    assert.equal(result.status, "success");
    assert.equal(result.data.exitCode, 0);
    assert.ok(calls.some((call) => call.url.endsWith("/status")));
    assert.ok(calls.some((call) => call.url.includes("/session/SESSION-123/actions")));
    assert.ok(!calls.some((call) => call.url.includes("__auto__")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
