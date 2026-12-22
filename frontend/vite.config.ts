import { execSync } from "node:child_process";
import { createReadStream, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const require = createRequire(import.meta.url);

function pkgDir(name: string): string {
  return dirname(require.resolve(`${name}/package.json`));
}

function pkgVersion(name: string): string {
  return JSON.parse(readFileSync(join(pkgDir(name), "package.json"), "utf8"))
    .version as string;
}

/**
 * Self-host the OCR runtime (tesseract.js worker, WASM core, English LSTM
 * data) under /ocr/<version>/ instead of tesseract.js's CDN default: the
 * Android APK runs offline and the CSP only allows same-origin scripts.
 * The version is in the path because the backends serve non-/assets files
 * with immutable caching. Keep OCR_BASE in src/lib/scan/ocr.ts in step via
 * the injected __OCR_BASE__ define.
 */
function ocrAssets(): Plugin {
  const base = `/ocr/${pkgVersion("tesseract.js")}`;
  const files: Record<string, string> = {
    "worker.min.js": join(pkgDir("tesseract.js"), "dist/worker.min.js"),
    "tesseract-core-simd-lstm.wasm.js": join(
      pkgDir("tesseract.js-core"),
      "tesseract-core-simd-lstm.wasm.js",
    ),
    "tesseract-core-lstm.wasm.js": join(
      pkgDir("tesseract.js-core"),
      "tesseract-core-lstm.wasm.js",
    ),
    // LSTM-only integer model: ~3 MB, the same data tesseract.js picks
    // for OEM.LSTM_ONLY from its CDN.
    "eng.traineddata.gz": join(
      pkgDir("@tesseract.js-data/eng"),
      "4.0.0_best_int/eng.traineddata.gz",
    ),
  };
  const contentType = (name: string) =>
    name.endsWith(".js") ? "text/javascript" : "application/octet-stream";

  return {
    name: "ocr-assets",
    config: () => ({ define: { __OCR_BASE__: JSON.stringify(base) } }),
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split("?")[0] ?? "";
        if (!url.startsWith(`${base}/`)) return next();
        const file = files[url.slice(base.length + 1)];
        if (!file) return next();
        // No Content-Encoding: tesseract.js gunzips the .gz itself.
        res.setHeader("Content-Type", contentType(url));
        createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const [name, file] of Object.entries(files)) {
        this.emitFile({
          type: "asset",
          fileName: `${base.slice(1)}/${name}`,
          source: readFileSync(file),
        });
      }
    },
  };
}

/** Short commit of the tree being built, for Settings → About ("" if none). */
function gitCommit(): string {
  try {
    return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

export default defineConfig({
  plugins: [react(), ocrAssets()],
  define: {
    // package.json's version is synced from backend/pyproject.toml.
    "import.meta.env.VITE_APP_VERSION": JSON.stringify(
      JSON.parse(readFileSync("package.json", "utf8")).version,
    ),
    "import.meta.env.VITE_APP_COMMIT": JSON.stringify(gitCommit()),
  },
  server: {
    proxy: {
      "/api": {
        target: process.env.API_URL ?? "http://localhost:8000",
        changeOrigin: true,
      },
    },
  },
});
