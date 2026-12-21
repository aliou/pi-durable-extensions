import { existsSync, readFileSync, readdirSync } from "node:fs";

const config = JSON.parse(readFileSync(".changeset/config.json", "utf8"));
const fixed = new Set(config.fixed.flat());
const ignored = new Set(config.ignore ?? []);

const missing = [];
for (const entry of readdirSync("packages", { withFileTypes: true })) {
  const path = `packages/${entry.name}/package.json`;
  if (!entry.isDirectory() || !existsSync(path)) continue;
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  if (manifest.private || ignored.has(manifest.name) || fixed.has(manifest.name)) continue;
  missing.push(manifest.name);
}

if (missing.length > 0) {
  for (const name of missing) {
    console.error(`${name} is not in the "fixed" group of .changeset/config.json`);
  }
  console.error(
    "All published packages share one version and the release workflow tags that version. Add the package to the \"fixed\" group, or to \"ignore\" if it is never released.",
  );
  process.exitCode = 1;
}
