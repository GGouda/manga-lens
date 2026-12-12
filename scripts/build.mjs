import { build } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ensureModels } from './download-models.mjs';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');

await ensureModels(root);

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, 'icons'), { recursive: true });
fs.mkdirSync(path.join(dist, 'ort'), { recursive: true });
fs.mkdirSync(path.join(dist, 'models'), { recursive: true });

// 1. Service Worker (ES module)
await build({
  root,
  configFile: false,
  logLevel: 'warn',
  build: {
    outDir: dist,
    emptyOutDir: false,
    sourcemap: false,
    minify: true,
    lib: {
      entry: path.join(root, 'src/background/index.ts'),
      formats: ['es'],
      fileName: () => 'background.js',
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});

// 2. Content Script (self-contained IIFE)
await build({
  root,
  configFile: false,
  logLevel: 'warn',
  build: {
    outDir: dist,
    emptyOutDir: false,
    sourcemap: false,
    minify: true,
    lib: {
      entry: path.join(root, 'src/content/index.ts'),
      name: 'MangaLensContent',
      formats: ['iife'],
      fileName: () => 'content.js',
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
        extend: true,
      },
    },
  },
});

// 3. Popup HTML + CSS + JS
await build({
  root: path.join(root, 'src/popup'),
  base: './',
  configFile: false,
  logLevel: 'warn',
  build: {
    outDir: dist,
    emptyOutDir: false,
    sourcemap: false,
    minify: true,
    rollupOptions: {
      input: path.join(root, 'src/popup/index.html'),
      output: {
        entryFileNames: 'popup.js',
        assetFileNames: (asset) => (asset.name?.endsWith('.css') ? 'popup.css' : 'assets/[name][extname]'),
      },
    },
  },
});

// 4a. Offscreen Bridge Page (tiny, zero-blocking main thread)
await build({
  root: path.join(root, 'src/offscreen'),
  base: './',
  configFile: false,
  logLevel: 'warn',
  build: {
    outDir: dist,
    emptyOutDir: false,
    sourcemap: false,
    minify: true,
    rollupOptions: {
      input: path.join(root, 'src/offscreen/offscreen.html'),
      output: {
        entryFileNames: 'offscreen.js',
        chunkFileNames: 'assets/[name]-[hash].js',
      },
    },
  },
});

// 4b. Dedicated OCR Web Worker (pure WASM ORT + canvas-native PP-OCRv6 Small, off UI thread)
await build({
  root,
  configFile: false,
  logLevel: 'warn',
  resolve: {
    alias: {
      'onnxruntime-web': path.join(root, 'node_modules/onnxruntime-web/dist/ort.wasm.min.mjs'),
    },
  },
  build: {
    outDir: dist,
    emptyOutDir: false,
    sourcemap: false,
    minify: true,
    lib: {
      entry: path.join(root, 'src/offscreen/ocrWorker.ts'),
      formats: ['es'],
      fileName: () => 'ocr-worker.js',
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});

// 5. Rename index.html -> popup.html & copy manifest, ORT WASM, and PP-OCRv5 models
fs.renameSync(path.join(dist, 'index.html'), path.join(dist, 'popup.html'));
fs.copyFileSync(path.join(root, 'public/manifest.json'), path.join(dist, 'manifest.json'));

const ortSrc = path.join(root, 'node_modules/onnxruntime-web/dist');
for (const f of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
  const srcFile = path.join(ortSrc, f);
  if (fs.existsSync(srcFile)) {
    fs.copyFileSync(srcFile, path.join(dist, 'ort', f));
  }
}

const modelsSrc = path.join(root, 'public/models');
if (fs.existsSync(modelsSrc)) {
  for (const f of fs.readdirSync(modelsSrc)) {
    fs.copyFileSync(path.join(modelsSrc, f), path.join(dist, 'models', f));
  }
}

// 6. Generate minimal crisp monochrome ink-lens PNG icons
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function makeIconPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const rOuter = size * 0.42;
  const rInner = size * 0.25;
  const rDot = size * 0.1;

  for (let y = 0; y < size; y++) {
    const row = y * (1 + size * 4);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      const idx = row + 1 + x * 4;
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.hypot(dx, dy);

      const pad = size * 0.08;
      const inBox = x >= pad && x <= size - 1 - pad && y >= pad && y <= size - 1 - pad;
      let r = 20, g = 20, b = 22, a = inBox ? 255 : 0;

      if (d <= rOuter && d >= rInner) {
        r = 224; g = 164; b = 88; a = 255;
      } else if (d <= rDot) {
        r = 242; g = 239; b = 233; a = 255;
      }
      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const sz of [16, 48, 128]) {
  fs.writeFileSync(path.join(dist, 'icons', `icon${sz}.png`), makeIconPng(sz));
}

console.log('Built manga-lens v2 into dist/');
