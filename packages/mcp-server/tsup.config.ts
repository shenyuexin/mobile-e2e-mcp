import { defineConfig } from "tsup";

const enableSourcemap = process.env.M2E_BUNDLE_SOURCEMAP === "1";

const workspacePackages = [
  "@mobile-e2e-mcp/contracts",
  "@mobile-e2e-mcp/core",
  "@mobile-e2e-mcp/adapter-maestro",
  "@mobile-e2e-mcp/adapter-vision",
  "@mobile-e2e-mcp/explorer",
];

export default defineConfig([
  {
    entry: ["src/index.ts", "src/bin-stdio.ts", "src/sdk.ts"],
    format: ["cjs"],
    target: "node20",
    platform: "node",
    bundle: true,
    splitting: false,
    sourcemap: enableSourcemap,
    minify: true,
    esbuildOptions(options) {
      options.keepNames = true;
    },
    clean: false,
    outDir: "bundle",
    treeshake: true,
    noExternal: workspacePackages,
    outExtension: () => ({
      js: ".cjs",
    }),
  },
  {
    entry: ["src/sdk.ts"],
    format: ["esm"],
    target: "node20",
    platform: "node",
    bundle: true,
    splitting: false,
    sourcemap: enableSourcemap,
    minify: true,
    esbuildOptions(options) {
      options.keepNames = true;
    },
    clean: false,
    outDir: "bundle",
    treeshake: true,
    noExternal: workspacePackages,
    banner: {
      js: 'import { createRequire as __m2eCreateRequire } from "node:module"; const require = __m2eCreateRequire(import.meta.url);',
    },
    outExtension: () => ({
      js: ".mjs",
    }),
  },
]);
