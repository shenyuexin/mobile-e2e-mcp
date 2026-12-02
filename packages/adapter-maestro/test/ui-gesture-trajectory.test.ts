import assert from "node:assert/strict";
import test from "node:test";
import type { DrawGestureSpec, UiPoint } from "@mobile-e2e-mcp/contracts";
import { performGestureWithMaestroTool } from "../src/ui-action-gesture.ts";
import { normalizePerformGesture, resolveGestureCoordinates } from "../src/ui-gesture-model.ts";

function drawSpec(partial: Partial<DrawGestureSpec> = {}): DrawGestureSpec {
  return { type: "draw", ...partial };
}

function points(...coords: Array<[number, number]>): UiPoint[] {
  return coords.map(([x, y]) => ({ x, y }));
}

test("draw samples with tMs produce exact segmentDurationsMs", () => {
  const normalized = normalizePerformGesture(
    drawSpec({
      samples: [
        { x: 10, y: 10, tMs: 0 },
        { x: 20, y: 20, tMs: 120 },
        { x: 30, y: 15, tMs: 275 },
      ],
    }),
  );
  assert.equal(typeof normalized, "object");
  if (typeof normalized === "string") return;
  assert.equal(normalized.type, "draw");
  if (normalized.type !== "draw") return;
  assert.deepEqual(normalized.points, points([10, 10], [20, 20], [30, 15]));
  assert.deepEqual(normalized.segmentDurationsMs, [120, 155]);
});

test("draw samples with timeSeconds produce exact segmentDurationsMs", () => {
  const normalized = normalizePerformGesture(
    drawSpec({
      samples: [
        { x: 0, y: 0, timeSeconds: 0.1 },
        { x: 1, y: 1, timeSeconds: 0.45 },
        { x: 2, y: 0, timeSeconds: 0.9 },
      ],
    }),
  );
  if (typeof normalized === "string" || normalized.type !== "draw") {
    assert.fail(`unexpected normalization: ${String(normalized)}`);
  }
  assert.deepEqual(normalized.segmentDurationsMs, [350, 450]);
});

test("point-based draws split durationMs evenly into segmentDurationsMs", () => {
  const normalized = normalizePerformGesture(
    drawSpec({ points: points([0, 0], [1, 1], [2, 2], [3, 3]), durationMs: 600 }),
  );
  if (typeof normalized === "string" || normalized.type !== "draw") {
    assert.fail(`unexpected normalization: ${String(normalized)}`);
  }
  assert.deepEqual(normalized.segmentDurationsMs, [200, 200, 200]);
});

test("invalid timestamps fail normalization cleanly", async () => {
  const invalidSpecs: DrawGestureSpec[] = [
    drawSpec({ samples: [{ x: 0, y: 0, tMs: -1 }, { x: 1, y: 1, tMs: 10 }] }),
    drawSpec({ samples: [{ x: 0, y: 0, tMs: Number.NaN }, { x: 1, y: 1, tMs: 10 }] }),
    drawSpec({ samples: [{ x: 0, y: 0, tMs: 100 }, { x: 1, y: 1, tMs: 50 }] }),
    drawSpec({ samples: [{ x: 0, y: 0, tMs: 0 }, { x: 1, y: 1 }] }),
    drawSpec({ samples: [{ x: 0, y: 0 }] }),
  ];
  for (const spec of invalidSpecs) {
    const normalized = normalizePerformGesture(spec);
    assert.equal(typeof normalized, "string", `expected validation error for ${JSON.stringify(spec)}`);
    if (typeof normalized !== "string") continue;
    assert.match(normalized, /timestamp|2 to 1000 points or samples/);

    const result = await performGestureWithMaestroTool({
      sessionId: "gesture-invalid-timestamps",
      platform: "ios",
      deviceId: "SIM-UDID",
      dryRun: true,
      gesture: spec,
    });
    assert.equal(result.status, "failed");
    assert.match(result.nextSuggestions[0] ?? "", /Invalid gesture configuration/);
  }
});

test("coordinateOrigin bottom-left flips normalized y before mapping", () => {
  const normalized = normalizePerformGesture(
    drawSpec({
      coordinateMode: "normalized",
      coordinateOrigin: "bottom-left",
      samples: [{ x: 0, y: 0, tMs: 0 }, { x: 1, y: 1, tMs: 100 }],
    }),
  );
  if (typeof normalized === "string" || normalized.type !== "draw") {
    assert.fail(`unexpected normalization: ${String(normalized)}`);
  }
  const resolved = resolveGestureCoordinates(normalized, { width: 100, height: 200 });
  assert.deepEqual(resolved.resolvedPoints, [
    { x: 0, y: 200 },
    { x: 100, y: 0 },
  ]);
});

test("coordinateOrigin bottom-left inverts within container and viewport in absolute mode", () => {
  const withContainer = normalizePerformGesture(
    drawSpec({
      coordinateMode: "absolute",
      coordinateOrigin: "bottom-left",
      containerBounds: { x: 50, y: 100, width: 200, height: 400 },
      points: points([100, 100], [200, 500]),
    }),
  );
  if (typeof withContainer === "string" || withContainer.type !== "draw") {
    assert.fail(`unexpected normalization: ${String(withContainer)}`);
  }
  const containerResolved = resolveGestureCoordinates(withContainer);
  // y' = container.y + container.height - (y - container.y)
  assert.deepEqual(containerResolved.resolvedPoints, [
    { x: 100, y: 100 + 400 - (100 - 100) },
    { x: 200, y: 100 + 400 - (500 - 100) },
  ]);

  const withViewport = normalizePerformGesture(
    drawSpec({
      coordinateMode: "absolute",
      coordinateOrigin: "bottom-left",
      points: points([10, 20], [30, 180]),
    }),
  );
  if (typeof withViewport === "string" || withViewport.type !== "draw") {
    assert.fail(`unexpected normalization: ${String(withViewport)}`);
  }
  const viewportResolved = resolveGestureCoordinates(withViewport, { width: 100, height: 200 });
  assert.deepEqual(viewportResolved.resolvedPoints, [
    { x: 10, y: 180 },
    { x: 30, y: 20 },
  ]);
});

test("performGesture dry-run includes segmentDurationsMs on PerformGestureData", async () => {
  const result = await performGestureWithMaestroTool({
    sessionId: "gesture-trajectory-dry-run",
    platform: "ios",
    deviceId: "FB1859DD-41E1-4DAC-8031-6E831DC5CB04",
    dryRun: true,
    gesture: drawSpec({
      samples: [
        { x: 10, y: 10, tMs: 0 },
        { x: 40, y: 20, tMs: 75 },
        { x: 80, y: 30, tMs: 180 },
      ],
    }),
  });
  assert.equal(result.status, "success");
  assert.equal(result.data.dryRun, true);
  assert.equal(result.data.gestureType, "draw");
  assert.deepEqual(result.data.segmentDurationsMs, [75, 105]);
});
