#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";

const [type, operation, target, ...rest] = process.argv.slice(2);
const json = (value) => console.log(JSON.stringify(value));

function thickness(script) {
  return Number(/"thickness", ([\d.]+)/.exec(readFileSync(script, "utf8"))[1]);
}

function decode(id) {
  const digits = id.replaceAll("-", "");
  return Number.parseInt(digits.slice(-6), 16) / 100;
}

if (type === "server") {
  console.log("the cad server is already running");
} else if (type === "run") {
  const source = readFileSync(operation, "utf8");
  if (source.includes("undefined_name")) {
    console.error("NameError: name 'undefined_name' is not defined");
    process.exit(1);
  }
  const size = Math.round(thickness(operation) * 100)
    .toString(16)
    .padStart(12, "0");
  const model = /@model\s+def (\w+)/.exec(source)[1];
  console.log(
    [
      `built ${operation}::${model} cold in 1.71s: bodies 1 run; 12 misses, 0 hits`,
      "  parts 1 · bounds 30 × 43 × 60 mm · joints 0 · sequences 0",
      `  id: 4c5ff42e-eb64-56cd-a0ca-${size}`,
      "  view: http://127.0.0.1:3245/document",
    ].join("\n"),
  );
} else if (operation === "inspect") {
  json({
    summary: {
      parts: { occurrences: 1 },
      bounds: { min: [0, 0, 0], max: [30, 30, 30], size: [30, 30, 30] },
      volume: 900,
      parameters: [
        {
          name: "thickness",
          value: type === "model" ? decode(target) : 6,
          unit: "mm",
          min: 0.1,
          max: 12,
          source: "plate.py",
        },
      ],
    },
    closure: { key: basename(target) },
  });
} else if (operation === "dfm") {
  const passes = decode(target) >= 0.8;
  json({
    ok: passes,
    summary: passes ? "OK plate" : "FAILED plate: 1 error(s)",
    findings: passes
      ? []
      : [
          {
            severity: "error",
            code: "printing.wall",
            message: "wall is under the 0.8 mm minimum",
            location: "plate/face 1",
            hint: "thicken it",
          },
        ],
  });
  process.exit(passes ? 0 : 1);
} else if (operation === "export") {
  for (const file of rest) writeFileSync(resolve(file), `${target} ${file}`);
} else if (operation === "snapshot") {
  writeFileSync(resolve(rest[0]), "picture");
}
