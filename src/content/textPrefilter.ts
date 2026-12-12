export interface TextPrefilterResult {
  hasLikelyText: boolean;
  confidence: number;
}

/**
 * Pure-TS projection / edge-transition prefilter on the central 180x180 region
 * around the cursor. Skips cloud Vision calls when the user clicks blank artwork.
 */
export function detectLikelyTextInRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  regionSize = 180
): TextPrefilterResult {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return { hasLikelyText: true, confidence: 0.5 };
  }

  const half = Math.floor(regionSize / 2);
  const cx = Math.floor(width / 2);
  const cy = Math.floor(height / 2);
  const x0 = Math.max(0, cx - half);
  const y0 = Math.max(0, cy - half);
  const x1 = Math.min(width, cx + half);
  const y1 = Math.min(height, cy + half);

  let darkCount = 0;
  let lightCount = 0;
  let strongTransitions = 0;
  let totalPixels = 0;

  for (let y = y0; y < y1; y += 2) {
    let prevLum = -1;
    for (let x = x0; x < x1; x += 2) {
      const idx = (y * width + x) * 4;
      const lum = (data[idx] * 77 + data[idx + 1] * 150 + data[idx + 2] * 29) >> 8;
      if (lum <= 75) darkCount++;
      else if (lum >= 185) lightCount++;
      if (prevLum >= 0 && Math.abs(lum - prevLum) >= 95) {
        strongTransitions++;
      }
      prevLum = lum;
      totalPixels++;
    }
  }

  if (totalPixels === 0) return { hasLikelyText: false, confidence: 0 };

  const darkRatio = darkCount / totalPixels;
  const lightRatio = lightCount / totalPixels;
  const transitionRatio = strongTransitions / totalPixels;

  // Permissive enough for short single-word names in clean white speech bubbles,
  // while still skipping blank sky / flat-black artwork regions.
  const bimodal = Math.min(darkRatio, lightRatio) >= 0.004 && Math.max(darkRatio, lightRatio) >= 0.15;
  const hasLikelyText = bimodal && transitionRatio >= 0.006;
  const confidence = Math.min(1, transitionRatio * 8);

  return { hasLikelyText, confidence };
}

export function checkCanvasTextPresence(canvas: HTMLCanvasElement): TextPrefilterResult {
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return { hasLikelyText: true, confidence: 0.5 };
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return detectLikelyTextInRgba(img.data, img.width, img.height);
  } catch {
    return { hasLikelyText: true, confidence: 0.5 };
  }
}
