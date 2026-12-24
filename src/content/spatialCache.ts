import type { LookupResponse } from '../shared/types';

interface SpatialEntry {
  seriesId: string;
  ch: number;
  imgKey: string | number;
  localX: number;
  localY: number;
  response: LookupResponse;
  cachedAt: number;
}

export class SpatialLookupCache {
  private entries: SpatialEntry[] = [];

  constructor(
    private readonly radiusPx = 24,
    private readonly maxEntries = 64,
    private readonly ttlMs = 10 * 60 * 1000
  ) {}

  find(
    seriesId: string,
    ch: number,
    imgKey: string | number,
    localX: number,
    localY: number,
    radiusOverride = this.radiusPx,
    scaleX = 1,
    scaleY = 1
  ): LookupResponse | null {
    const now = Date.now();
    let bestIdx = -1;
    let bestDist = radiusOverride + 1;

    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (now - e.cachedAt > this.ttlMs) {
        this.entries.splice(i, 1);
        continue;
      }
      if (e.seriesId !== seriesId || e.ch !== ch || e.imgKey !== imgKey) continue;
      const dist = Math.hypot((localX - e.localX) * scaleX, (localY - e.localY) * scaleY);
      if (dist <= radiusOverride && dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }

    if (bestIdx < 0) return null;
    const [hit] = this.entries.splice(bestIdx, 1);
    this.entries.push(hit);
    return hit.response;
  }

  set(
    seriesId: string,
    ch: number,
    imgKey: string | number,
    localX: number,
    localY: number,
    response: LookupResponse,
    dedupeRadius = 12,
    scaleX = 1,
    scaleY = 1
  ): void {
    if (response.status !== 'match' || !response.candidates?.length) return;
    const now = Date.now();
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (
        e.seriesId === seriesId &&
        e.ch === ch &&
        e.imgKey === imgKey &&
        Math.hypot((localX - e.localX) * scaleX, (localY - e.localY) * scaleY) <= dedupeRadius
      ) {
        this.entries.splice(i, 1);
      }
    }
    this.entries.push({ seriesId, ch, imgKey, localX, localY, response, cachedAt: now });
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
  }

  clear(): void {
    this.entries = [];
  }

  get size(): number {
    return this.entries.length;
  }
}
