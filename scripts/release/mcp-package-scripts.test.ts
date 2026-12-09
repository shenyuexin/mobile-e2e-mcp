import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const thisDir = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = resolve(thisDir, "..", "..");

test("mcp-server bundle script builds explorer (and deps) before bundling", () => {
  const pkg = JSON.parse(
    readFileSync(resolve(repoRoot, "packages/mcp-server/package.json"), "utf8")
  ) as {
    scripts?: Record<string, string>;
  };

  const buildScript = pkg.scripts?.build ?? "";
  const bundleScript = pkg.scripts?.bundle ?? "";

  // Workspace builds are topological (`pnpm -r build` / `...` dependency
  // expansion), so plain `tsc` here resolves explorer types from the
  // already-built workspace dependency graph.
  assert.equal(buildScript, "tsc -p tsconfig.json");
  assert.match(bundleScript, /--filter @shenyuexin\/mobile-e2e-mcp\.\.\. build/);
  assert.ok(
    bundleScript.indexOf("--filter @shenyuexin/mobile-e2e-mcp... build") <
      bundleScript.indexOf("tsup --config tsup.config.ts"),
    "explorer and other workspace deps must be built before the MCP bundle is compiled"
  );
});

test("release metadata commits include GitNexus-updated AGENTS guide", () => {
  const workflow = readFileSync(resolve(repoRoot, ".github/workflows/release-mcp.yml"), "utf8");
  const prepareScript = readFileSync(resolve(repoRoot, "scripts/release/prepare-mcp-release.ts"), "utf8");

  assert.match(workflow, /git diff --quiet -- CHANGELOG\.md repomix-output\.xml AGENTS\.md/);
  assert.match(workflow, /git add CHANGELOG\.md repomix-output\.xml AGENTS\.md/);
  assert.match(prepareScript, /AGENTS\.md/);
});

test("release workflow uses pure npm OIDC trusted publishing without NODE_AUTH_TOKEN", () => {
  const workflow = readFileSync(resolve(repoRoot, ".github/workflows/release-mcp.yml"), "utf8");

  assert.match(workflow, /id-token:\s*write/);
  assert.match(workflow, /npm publish --access public --provenance --loglevel verbose/);
  assert.doesNotMatch(workflow, /NODE_AUTH_TOKEN/);
  assert.doesNotMatch(workflow, /secrets\.NPM_TOKEN/);
  assert.doesNotMatch(workflow, /registry-url:/);
});

test("release scripts and workflow invoke npx --yes for repomix to avoid interactive prompts", () => {
  const workflow = readFileSync(resolve(repoRoot, ".github/workflows/release-mcp.yml"), "utf8");
  const prepareScript = readFileSync(resolve(repoRoot, "scripts/release/prepare-mcp-release.ts"), "utf8");
  const checklistScript = readFileSync(resolve(repoRoot, "scripts/release/release-checklist.ts"), "utf8");

  assert.match(workflow, /npx --yes repomix@latest/);
  assert.match(prepareScript, /npx --yes repomix@latest/);
  assert.match(checklistScript, /npx --yes repomix@latest/);
});
