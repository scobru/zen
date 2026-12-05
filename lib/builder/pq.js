// lib/builder/pq.js — Build script for src/pq/vendor.js
// Mirrors the pattern from lib/builder/crypto.js.
//
// Bundles @noble/post-quantum (ml-kem768 + ml-dsa65) into a self-contained
// ES module at src/pq/vendor.js so zen.js / zen.min.js retain zero runtime deps.
// If esbuild is not found and src/pq/vendor.js already exists, skips gracefully.

import fs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { dirname as __dirnameOf } from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = __dirnameOf(__filename);
const rootDir = nodePath.resolve(__dirname, "../..");
const outDir = nodePath.join(rootDir, "src/pq");
const outFile = nodePath.join(outDir, "vendor.js");

async function buildPq() {
  let esbuild;
  try {
    esbuild = await import("esbuild");
  } catch (e) {
    if (fs.existsSync(outFile)) {
      console.log(
        "esbuild not available, skipping PQ vendor build (using pre-built src/pq/vendor.js)",
      );
      return;
    }
    throw new Error(
      "esbuild is required to build src/pq/vendor.js: " + e.message,
    );
  }

  const entryContents = [
    'import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";',
    'import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";',
    "export { ml_kem768, ml_dsa65 };",
  ].join("\n");

  console.log("building src/pq/vendor.js...");
  const result = await esbuild.build({
    stdin: {
      contents: entryContents,
      resolveDir: rootDir,
      sourcefile: "pq-entry.js",
      loader: "js",
    },
    bundle: true,
    format: "iife",
    globalName: "__zenPQ",
    platform: "neutral",
    mainFields: ["module", "main"],
    target: "es2020",
    minify: true,
    legalComments: "none",
    write: false,
  });

  if (!result.outputFiles || !result.outputFiles.length) {
    throw new Error("esbuild produced no output for src/pq/vendor.js");
  }

  let code = result.outputFiles[0].text.trim();
  if (!code.endsWith(";")) {
    code += ";";
  }

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outFile, code + "\nexport default __zenPQ;\n");

  const size = fs.statSync(outFile).size;
  console.log(`src/pq/vendor.js built: ${size} bytes`);
}

if (process.argv[1] && nodePath.resolve(process.argv[1]) === __filename) {
  buildPq().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}

export default buildPq;
