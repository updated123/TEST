import fs from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const ASSETS_DEST = path.join(ROOT, "dist", "assets");

const resolveExistingPath = async (...candidates) => {
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try the next known package layout.
    }
  }
  throw new Error(`Unable to locate required asset. Tried: ${candidates.join(", ")}`);
};

const rootNodeModules = path.join(ROOT, "node_modules");
const workspaceNodeModules = path.join(ROOT, "..", "..", "node_modules");
const dependencyPath = (...segments) => [
  path.join(rootNodeModules, ...segments),
  path.join(workspaceNodeModules, ...segments),
];

await fs.mkdir(ASSETS_DEST, { recursive: true });

const htmxSource = await resolveExistingPath(
  ...dependencyPath("htmx.org", "dist", "htmx.min.js"),
);
await fs.copyFile(htmxSource, path.join(ASSETS_DEST, "htmx.min.js"));

const sseSource = await resolveExistingPath(
  ...dependencyPath("htmx-ext-sse", "sse.js"),
  ...dependencyPath("htmx-ext-sse", "dist", "sse.js"),
);
await fs.copyFile(sseSource, path.join(ASSETS_DEST, "htmx-ext-sse.js"));
const clientBuild = await Bun.build({
  entrypoints: [
    path.join(ROOT, "src", "client", "factory-client.ts"),
    path.join(ROOT, "src", "client", "factory-preview.ts"),
  ],
  outdir: ASSETS_DEST,
  target: "browser",
  format: "iife",
  minify: false,
});
if (!clientBuild.success) {
  throw new Error(clientBuild.logs.map((log) => log.message).join("\n"));
}
