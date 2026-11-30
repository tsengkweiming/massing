import { defineConfig, type Plugin } from 'vitest/config';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';
import { createReadStream, cpSync, existsSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';

const DATA_DIR = fileURLToPath(new URL('./data', import.meta.url));

const MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream',
};

/**
 * Serve the git-ignored data/ directory (preprocessed packs, coverage.json)
 * at /data in dev, and copy coverage.json + packs/ into dist/data on build.
 * Raw downloads under data/raw are never served or copied.
 */
function dataDir(): Plugin {
  let outDir = 'dist';
  return {
    name: 'massing-data-dir',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/data', (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? '/').split('?')[0]);
        const file = resolve(DATA_DIR, `.${rel}`);
        const allowed = file === join(DATA_DIR, 'coverage.json') || file.startsWith(join(DATA_DIR, 'packs') + sep);
        if (!allowed || !existsSync(file) || !statSync(file).isFile()) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.setHeader('Content-Type', MIME[extname(file)] ?? 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-cache');
        createReadStream(file).on('error', next).pipe(res);
      });
    },
    writeBundle() {
      const target = join(outDir, 'data');
      if (existsSync(join(DATA_DIR, 'coverage.json'))) {
        cpSync(join(DATA_DIR, 'coverage.json'), join(target, 'coverage.json'));
      }
      if (existsSync(join(DATA_DIR, 'packs'))) cpSync(join(DATA_DIR, 'packs'), join(target, 'packs'), { recursive: true });
    },
  };
}

export default defineConfig({
  // GitHub Pages serves the site under /<repo>/ (set by .github/workflows/pages.yml).
  base: process.env.BASE_PATH ?? '/',
  plugins: [tailwindcss(), dataDir()],
  resolve: {
    alias: [
      { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
      // rhino3dm's default entry is a CommonJS/UMD build with Node-only code
      // (require("ws")); the browser uses its ES module build. Vitest (Node)
      // keeps the default entry, which works there.
      ...(process.env.VITEST ? [] : [{ find: /^rhino3dm$/, replacement: 'rhino3dm/rhino3dm.module.js' }]),
    ],
  },
  // manifold-3d ships an Emscripten WASM loader; pre-bundling breaks its wasm lookup.
  optimizeDeps: { exclude: ['manifold-3d', 'rhino3dm'] },
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        // MapLibre is ~800 kB on its own; keep it in a cacheable chunk.
        manualChunks: { maplibre: ['maplibre-gl'] },
      },
    },
    chunkSizeWarningLimit: 1100,
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 60_000,
  },
});
