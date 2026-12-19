import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { parse } from "yaml";

const workspace = parse(readFileSync("pnpm-workspace.yaml", "utf8"));
const pinned = Object.entries(workspace.overrides ?? {}).filter(([name]) =>
  name.startsWith("@earendil-works/"),
);

const paths = ["package.json"];
for (const entry of readdirSync("packages", { withFileTypes: true })) {
  if (entry.isDirectory() && existsSync(`packages/${entry.name}/package.json`)) {
    paths.push(`packages/${entry.name}/package.json`);
  }
}

const problems = [];
for (const path of paths) {
  const text = readFileSync(path, "utf8");
  const manifest = JSON.parse(text);
  for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    const deps = manifest[section];
    if (!deps) continue;
    for (const [name, range] of Object.entries(deps)) {
      const expected = pinned.find(([pin]) => pin === name)?.[1];
      if (!expected || range === expected) continue;
      problems.push(`${path}: ${section}["${name}"] is "${range}", expected "${expected}"`);
      if (process.argv.includes("--write")) {
        deps[name] = expected;
      }
    }
  }
  if (process.argv.includes("--write")) {
    const next = `${JSON.stringify(manifest, null, 2)}\n`;
    if (next !== text) writeFileSync(path, next);
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error("Run `pnpm deps:fix` to rewrite manifest versions from pnpm-workspace.yaml overrides.");
  process.exitCode = 1;
}
