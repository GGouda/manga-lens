import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MODEL_BASE = 'https://github.com/GGouda/pp-ocrv6-small-en-ort/releases/download/v1.0.0';

const MODELS = [
  {
    file: 'ppocrv6_small_det.ort',
    url: `${MODEL_BASE}/ppocrv6_small_det.ort`,
    sha256: 'fc72303e2aab1b1401960a4fbc315549ded30b1251952cf035cce81033a69a5b',
  },
  {
    file: 'ppocrv6_small_rec.ort',
    url: `${MODEL_BASE}/ppocrv6_small_rec.ort`,
    sha256: '0cf3abc36fc02a8985c84ad34cb95b460dcbcc0fc018c034e9508bccadeaaab0',
  },
  {
    file: 'ppocrv6_dict.txt',
    url: `${MODEL_BASE}/ppocrv6_dict.txt`,
    sha256: '89dccc6cb0a6a36c704e1175f8864e0176d7cfb61b0d0800ffd80c0d8846e1cb',
  },
];

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export async function ensureModels(rootDir) {
  const modelsDir = path.join(rootDir, 'public/models');
  fs.mkdirSync(modelsDir, { recursive: true });

  for (const { file, url, sha256 } of MODELS) {
    const dest = path.join(modelsDir, file);
    if (fs.existsSync(dest) && sha256Hex(fs.readFileSync(dest)) === sha256) continue;
    console.log(`Downloading ${file}...`);
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`Failed to download ${file} (${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    const got = sha256Hex(buf);
    if (got !== sha256) {
      throw new Error(`SHA-256 mismatch for ${file}: expected ${sha256}, got ${got}`);
    }
    fs.writeFileSync(dest, buf);
  }
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
  const root = path.resolve(import.meta.dirname, '..');
  await ensureModels(root);
  console.log('PP-OCRv6 Small EN surgical models ready in public/models/');
}
