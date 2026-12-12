// Lightweight non-blocking bridge on offscreen.html.
// Heavy ONNX/WASM execution runs inside a dedicated Web Worker (ocr-worker.js)
// so Chrome's shared extension UI thread (popup.html) is NEVER blocked.

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (data: unknown) => void>();

function getWorker(): Worker {
  if (!worker) {
    const workerUrl =
      typeof chrome !== 'undefined' && chrome.runtime?.getURL
        ? chrome.runtime.getURL('ocr-worker.js')
        : './ocr-worker.js';
    worker = new Worker(workerUrl, { type: 'module' });
    worker.onmessage = (ev: MessageEvent<{ id?: number }>) => {
      const id = ev.data?.id;
      if (typeof id === 'number') {
        const resolve = pending.get(id);
        if (resolve) {
          pending.delete(id);
          resolve(ev.data);
        }
      }
    };
    worker.onerror = (err) => {
      const msg = err.message || 'OCR worker error';
      for (const resolve of pending.values()) {
        resolve({ ready: false, items: [], elapsedMs: 0, error: msg });
      }
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return worker;
}

function callWorker(type: 'WARMUP' | 'RUN', imageDataUrl?: string): Promise<unknown> {
  const ortPath =
    typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL('ort/') : './ort/';
  const modelsBaseUrl =
    typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL('models/') : './models/';
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    getWorker().postMessage({ id, type, ortPath, modelsBaseUrl, imageDataUrl });
  });
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.target !== 'offscreen') return false;

    if (msg.type === 'OFFSCREEN_OCR_WARMUP') {
      void callWorker('WARMUP').then(sendResponse);
      return true;
    }

    if (msg.type === 'OFFSCREEN_OCR_RUN') {
      void callWorker('RUN', msg.imageDataUrl).then(sendResponse);
      return true;
    }

    return false;
  });
}
