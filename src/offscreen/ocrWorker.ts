import * as ort from 'onnxruntime-web';
import { PaddleOcrService } from 'ppu-paddle-ocr/web';
import type { OcrTextItem } from '../shared/types';

ort.env.wasm.numThreads = 1;
ort.env.wasm.simd = true;
ort.env.wasm.proxy = false;

let ocrService: PaddleOcrService | null = null;
let initPromise: Promise<PaddleOcrService> | null = null;

async function getOcrService(ortPath: string, modelsBaseUrl: string): Promise<PaddleOcrService> {
  if (ocrService?.isInitialized()) return ocrService;
  if (!initPromise) {
    initPromise = (async () => {
      ort.env.wasm.wasmPaths = ortPath;
      const service = new PaddleOcrService({
        model: {
          detection: `${modelsBaseUrl}ppocrv6_small_det.ort`,
          recognition: `${modelsBaseUrl}ppocrv6_small_rec.ort`,
          charactersDictionary: `${modelsBaseUrl}ppocrv6_dict.txt`,
        },
        session: {
          executionProviders: ['wasm'],
          // .ort files are pre-optimized flatbuffers; skip redundant graph re-optimization
          graphOptimizationLevel: 'disabled',
        },
        detection: {
          maxSideLength: 480,
          minimumAreaThreshold: 12,
          paddingVertical: 0.45,
          paddingHorizontal: 0.2,
        },
        recognition: {
          charactersDictionary: [],
          minimumConfidence: 0.35,
          mainThreadYieldMs: 0,
        },
      });
      await service.initialize();
      ocrService = service;
      return service;
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

async function dataUrlToOffscreenCanvas(dataUrl: string): Promise<OffscreenCanvas> {
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  const bmp = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    return canvas;
  } finally {
    bmp.close();
  }
}

interface WorkerRequest {
  id: number;
  type: 'WARMUP' | 'RUN';
  ortPath: string;
  modelsBaseUrl: string;
  imageDataUrl?: string;
}

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (!msg) return;

  if (msg.type === 'WARMUP') {
    const t0 = performance.now();
    getOcrService(msg.ortPath, msg.modelsBaseUrl)
      .then(() => {
        self.postMessage({ id: msg.id, ready: true, initMs: Math.round(performance.now() - t0) });
      })
      .catch((err) => {
        self.postMessage({ id: msg.id, ready: false, error: err instanceof Error ? err.message : String(err) });
      });
    return;
  }

  if (msg.type === 'RUN' && msg.imageDataUrl) {
    const t0 = performance.now();
    (async () => {
      const [service, canvas] = await Promise.all([
        getOcrService(msg.ortPath, msg.modelsBaseUrl),
        dataUrlToOffscreenCanvas(msg.imageDataUrl!),
      ]);
      const result = await service.recognize(canvas, { flatten: true });
      const items: OcrTextItem[] = (result.results ?? []).map((r) => ({
        text: r.text,
        box: {
          x: r.box.x,
          y: r.box.y,
          width: r.box.width,
          height: r.box.height,
        },
        confidence: r.confidence,
      }));
      self.postMessage({ id: msg.id, items, elapsedMs: Math.round(performance.now() - t0) });
    })().catch((err) => {
      self.postMessage({ id: msg.id, items: [], elapsedMs: 0, error: err instanceof Error ? err.message : String(err) });
    });
  }
};
