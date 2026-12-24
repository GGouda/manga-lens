import { detectLikelyTextInRgba } from '../content/textPrefilter';

export interface SwCropOutput {
  cleanCropDataUrl: string;
  hasLikelyText: boolean;
  /** Lazily renders & encodes the red-reticle variant ONLY if local OCR falls back to Vision AI. */
  getReticleCropDataUrl: () => Promise<string>;
}

async function blobToDataUrlFast(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${blob.type || 'image/webp'};base64,${btoa(bin)}`;
}

export async function addReticleToCropDataUrl(cleanCropDataUrl: string, patchSize = 384): Promise<string> {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap !== 'function') {
    return cleanCropDataUrl;
  }
  const res = await fetch(cleanCropDataUrl);
  const bmp = await createImageBitmap(await res.blob());
  try {
    const canvas = new OffscreenCanvas(patchSize, patchSize);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0, patchSize, patchSize);
    drawOpenReticle(ctx, patchSize);
    const blob = await canvas
      .convertToBlob({ type: 'image/webp', quality: 0.72 })
      .catch(() => canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 }));
    return await blobToDataUrlFast(blob);
  } finally {
    bmp.close();
  }
}

function drawOpenReticle(ctx: OffscreenCanvasRenderingContext2D, patchSize: number): void {
  const half = patchSize / 2;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(220, 38, 38, 0.85)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(half, half, 11, 0, Math.PI * 2);
  ctx.stroke();
  for (const [ax1, ay1, ax2, ay2] of [
    [half - 22, half, half - 15, half],
    [half + 15, half, half + 22, half],
    [half, half - 22, half, half - 15],
    [half, half + 15, half, half + 22],
  ]) {
    ctx.beginPath();
    ctx.moveTo(ax1, ay1);
    ctx.lineTo(ax2, ay2);
    ctx.stroke();
  }
  ctx.restore();
}

export async function captureAndCropInSw(
  captureDataUrl: string,
  clientX: number,
  clientY: number,
  viewW: number,
  viewH: number,
  dpr: number,
  patchSize = 384
): Promise<SwCropOutput> {
  const res = await fetch(captureDataUrl);
  const blob = await res.blob();
  const bmp = await createImageBitmap(blob);
  try {
    let scaleX = bmp.width / Math.max(1, viewW);
    let scaleY = bmp.height / Math.max(1, viewH);
    if (Math.abs(scaleX - scaleY) / Math.max(scaleX, scaleY, 0.001) > 0.05) {
      scaleX = dpr || 1;
      scaleY = dpr || 1;
    }
    const srcW = Math.max(1, Math.round(patchSize * scaleX));
    const srcH = Math.max(1, Math.round(patchSize * scaleY));
    const sx = clientX * scaleX - srcW / 2;
    const sy = clientY * scaleY - srcH / 2;

    const canvas = new OffscreenCanvas(patchSize, patchSize);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, patchSize, patchSize);

    // Clamp source rect explicitly so edge crops stay pixel-aligned with white padding across HiDPI/zoom levels
    const clipX0 = Math.max(0, sx);
    const clipY0 = Math.max(0, sy);
    const clipX1 = Math.min(bmp.width, sx + srcW);
    const clipY1 = Math.min(bmp.height, sy + srcH);
    if (clipX1 > clipX0 && clipY1 > clipY0) {
      const dx = ((clipX0 - sx) / srcW) * patchSize;
      const dy = ((clipY0 - sy) / srcH) * patchSize;
      const dw = ((clipX1 - clipX0) / srcW) * patchSize;
      const dh = ((clipY1 - clipY0) / srcH) * patchSize;
      ctx.drawImage(bmp, clipX0, clipY0, clipX1 - clipX0, clipY1 - clipY0, dx, dy, dw, dh);
    }

    const imgData = ctx.getImageData(0, 0, patchSize, patchSize);
    const hasLikelyText = detectLikelyTextInRgba(imgData.data, patchSize, patchSize).hasLikelyText;

    const cleanBlob = await canvas
      .convertToBlob({ type: 'image/webp', quality: 0.85 })
      .catch(() => canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 }));
    const cleanCropDataUrl = await blobToDataUrlFast(cleanBlob);

    let reticlePromise: Promise<string> | null = null;
    const getReticleCropDataUrl = () => {
      if (!reticlePromise) {
        drawOpenReticle(ctx, patchSize);
        reticlePromise = canvas
          .convertToBlob({ type: 'image/webp', quality: 0.72 })
          .catch(() => canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 }))
          .then(blobToDataUrlFast);
      }
      return reticlePromise;
    };

    return { cleanCropDataUrl, hasLikelyText, getReticleCropDataUrl };
  } finally {
    bmp.close();
  }
}
