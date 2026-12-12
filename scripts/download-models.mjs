import fs from 'node:fs';
import path from 'node:path';

const MODEL_BASE = 'https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/main';

const MODELS = [
  { file: 'ppocrv6_small_det.ort', url: `${MODEL_BASE}/detection/ort/PP-OCRv6_small_det.ort` },
  { file: 'ppocrv6_small_rec.ort', url: `${MODEL_BASE}/recognition/ort/PP-OCRv6_small_rec.ort` },
  { file: 'ppocrv6_dict.txt', url: `${MODEL_BASE}/recognition/ppocrv6_dict.txt` },
];

export async function ensureModels(rootDir) {
  const modelsDir = path.join(rootDir, 'public/models');
  fs.mkdirSync(modelsDir, { recursive: true });

  for (const { file, url } of MODELS) {
    const dest = path.join(modelsDir, file);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 1000) continue;
    console.log(`Downloading ${file}...`);
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`Failed to download ${file} (${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(dest, buf);
  }
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
  const root = path.resolve(import.meta.dirname, '..');
  await ensureModels(root);
  console.log('PP-OCRv6 Small models ready in public/models/');
}
