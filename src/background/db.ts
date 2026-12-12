import type { PortraitCacheRecord, SeriesRecord, SeriesRosterRecord } from '../shared/types';

const DB_NAME = 'manga-lens-v1';
const DB_VERSION = 6;
const MAX_IDB_PORTRAITS = 500;

const LEGACY_STORES = ['characters', 'events', 'portraits', 'pageBubbles', 'jobs', 'externalCharacters'] as const;

const seriesGenerationMap = new Map<string, number>();

export function getSeriesGeneration(seriesId: string): number {
  return seriesGenerationMap.get(seriesId) ?? 0;
}

export function bumpSeriesGeneration(seriesId: string): number {
  const next = (seriesGenerationMap.get(seriesId) ?? 0) + 1;
  seriesGenerationMap.set(seriesId, next);
  return next;
}

class LruCache<K, V> {
  private map = new Map<K, V>();
  constructor(private readonly maxEntries: number) {}

  get(key: K): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }

  delete(key: K): void {
    this.map.delete(key);
  }

  deleteWhere(predicate: (value: V, key: K) => boolean): void {
    for (const [k, v] of this.map.entries()) {
      if (predicate(v, k)) this.map.delete(k);
    }
  }

  clear(): void {
    this.map.clear();
  }
}

export interface CachedPortraitData {
  url: string;
  seriesId: string;
  blob: Blob;
  dataUrl: string;
}

interface DbMemoryCaches {
  rosters: LruCache<string, SeriesRosterRecord>;
  portraits: LruCache<string, CachedPortraitData>;
}

const memCacheByDb = new WeakMap<IDBDatabase, DbMemoryCaches>();

function getMem(db: IDBDatabase): DbMemoryCaches {
  let caches = memCacheByDb.get(db);
  if (!caches) {
    caches = {
      rosters: new LruCache<string, SeriesRosterRecord>(24),
      portraits: new LruCache<string, CachedPortraitData>(180),
    };
    memCacheByDb.set(db, caches);
  }
  return caches;
}

export function clearDbMemoryCaches(db: IDBDatabase): void {
  const caches = memCacheByDb.get(db);
  if (!caches) return;
  caches.rosters.clear();
  caches.portraits.clear();
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
  });
}

function openDbOnce(indexedDBImpl: IDBFactory): Promise<IDBDatabase> {
  const req = indexedDBImpl.open(DB_NAME, DB_VERSION);
  req.onupgradeneeded = (ev) => {
    const db = req.result;
    const tx = req.transaction!;
    const oldVersion = ev.oldVersion ?? 0;

    for (const dead of LEGACY_STORES) {
      if (db.objectStoreNames.contains(dead)) {
        db.deleteObjectStore(dead);
      }
    }
    if (!db.objectStoreNames.contains('series')) {
      db.createObjectStore('series', { keyPath: 'id' });
    }
    if (!db.objectStoreNames.contains('seriesRosters')) {
      db.createObjectStore('seriesRosters', { keyPath: 'seriesId' });
    } else if (oldVersion < 6) {
      // Clear v5 rosters that lacked character descriptions so v6 re-fetches 100-char rosters with bios
      tx.objectStore('seriesRosters').clear();
    }

    const portraitStore = db.objectStoreNames.contains('portraitCache')
      ? tx.objectStore('portraitCache')
      : db.createObjectStore('portraitCache', { keyPath: 'url' });
    if (!portraitStore.indexNames.contains('seriesId')) {
      portraitStore.createIndex('seriesId', 'seriesId', { unique: false });
    }
    if (!portraitStore.indexNames.contains('seriesKeys')) {
      portraitStore.createIndex('seriesKeys', 'seriesKeys', { unique: false, multiEntry: true });
    }
    if (!portraitStore.indexNames.contains('cachedAt')) {
      portraitStore.createIndex('cachedAt', 'cachedAt', { unique: false });
    }
  };
  return new Promise<IDBDatabase>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('IndexedDB upgrade blocked by another open connection.'));
  });
}

export async function openDb(indexedDBImpl: IDBFactory = indexedDB): Promise<IDBDatabase> {
  try {
    return await openDbOnce(indexedDBImpl);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/blocked/i.test(msg)) {
      await new Promise((r) => setTimeout(r, 500));
      return await openDbOnce(indexedDBImpl);
    }
    if (/backing store|UnknownError|QuotaExceededError|corrupt/i.test(msg)) {
      await new Promise<void>((resolve) => {
        const del = indexedDBImpl.deleteDatabase(DB_NAME);
        del.onsuccess = () => resolve();
        del.onerror = () => resolve();
        del.onblocked = () => resolve();
      });
      return await openDbOnce(indexedDBImpl);
    }
    throw err;
  }
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const mime = blob.type || 'image/webp';
  return `data:${mime};base64,${btoa(bin)}`;
}

export async function getSeries(db: IDBDatabase, seriesId: string): Promise<SeriesRecord | undefined> {
  const tx = db.transaction('series', 'readonly');
  return reqToPromise(tx.objectStore('series').get(seriesId));
}

export async function upsertSeries(
  db: IDBDatabase,
  seriesId: string,
  title: string,
  patch: Partial<SeriesRecord> = {}
): Promise<SeriesRecord> {
  const existing = await getSeries(db, seriesId);
  const now = Date.now();
  const next: SeriesRecord = existing
    ? {
        ...existing,
        title: title || existing.title,
        ...patch,
        highestCh: Math.max(existing.highestCh ?? 0, patch.highestCh ?? 0),
        updatedAt: now,
      }
    : {
        id: seriesId,
        title: title || seriesId,
        anilistMediaId: patch.anilistMediaId ?? null,
        hasTimeskipTag: patch.hasTimeskipTag,
        highestCh: patch.highestCh ?? 0,
        createdAt: now,
        updatedAt: now,
      };
  const tx = db.transaction('series', 'readwrite');
  tx.objectStore('series').put(next);
  await txDone(tx);
  return next;
}

export async function listSeries(db: IDBDatabase): Promise<SeriesRecord[]> {
  const tx = db.transaction('series', 'readonly');
  const all = await reqToPromise<SeriesRecord[]>(tx.objectStore('series').getAll());
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getSeriesRoster(db: IDBDatabase, seriesId: string): Promise<SeriesRosterRecord | undefined> {
  const mem = getMem(db).rosters.get(seriesId);
  if (mem) return mem;
  const tx = db.transaction('seriesRosters', 'readonly');
  const rec = await reqToPromise<SeriesRosterRecord | undefined>(tx.objectStore('seriesRosters').get(seriesId));
  if (rec) getMem(db).rosters.set(seriesId, rec);
  return rec;
}

export async function putSeriesRoster(db: IDBDatabase, rec: SeriesRosterRecord): Promise<void> {
  getMem(db).rosters.set(rec.seriesId, rec);
  const tx = db.transaction('seriesRosters', 'readwrite');
  tx.objectStore('seriesRosters').put(rec);
  await txDone(tx);
}

export async function getCachedPortrait(db: IDBDatabase, url: string): Promise<CachedPortraitData | undefined> {
  const mem = getMem(db).portraits.get(url);
  if (mem) return mem;
  const tx = db.transaction('portraitCache', 'readonly');
  const rec = await reqToPromise<PortraitCacheRecord | undefined>(tx.objectStore('portraitCache').get(url));
  if (!rec?.blob) return undefined;
  const dataUrl = await blobToDataUrl(rec.blob);
  const hydrated: CachedPortraitData = { url: rec.url, seriesId: rec.seriesId, blob: rec.blob, dataUrl };
  getMem(db).portraits.set(url, hydrated);
  return hydrated;
}

export async function putCachedPortrait(
  db: IDBDatabase,
  seriesId: string,
  url: string,
  blob: Blob,
  precomputedDataUrl?: string
): Promise<void> {
  const dataUrl = precomputedDataUrl ?? (await blobToDataUrl(blob));
  getMem(db).portraits.set(url, { url, seriesId, blob, dataUrl });

  const tx = db.transaction('portraitCache', 'readwrite');
  const store = tx.objectStore('portraitCache');
  const existing = await reqToPromise<PortraitCacheRecord | undefined>(store.get(url));
  const seriesKeys = Array.from(new Set([...(existing?.seriesKeys ?? []), seriesId]));
  store.put({
    url,
    seriesId: existing?.seriesId || seriesId,
    seriesKeys,
    blob,
    cachedAt: Date.now(),
  } satisfies PortraitCacheRecord);

  const count = await reqToPromise(store.count());
  if (count > MAX_IDB_PORTRAITS) {
    const excess = count - MAX_IDB_PORTRAITS;
    const idx = store.index('cachedAt');
    let deleted = 0;
    await new Promise<void>((resolve) => {
      const curReq = idx.openCursor();
      curReq.onsuccess = () => {
        const cur = curReq.result;
        if (!cur || deleted >= excess) {
          resolve();
          return;
        }
        const key = String(cur.primaryKey);
        getMem(db).portraits.delete(key);
        cur.delete();
        deleted++;
        cur.continue();
      };
      curReq.onerror = () => resolve();
    });
  }
  await txDone(tx);
}

export async function clearSeries(db: IDBDatabase, seriesId: string): Promise<void> {
  bumpSeriesGeneration(seriesId);
  const mem = getMem(db);
  mem.rosters.delete(seriesId);
  mem.portraits.deleteWhere((v) => v.seriesId === seriesId);

  const tx = db.transaction(['series', 'seriesRosters', 'portraitCache'], 'readwrite');
  tx.objectStore('series').delete(seriesId);
  tx.objectStore('seriesRosters').delete(seriesId);

  const pStore = tx.objectStore('portraitCache');
  const idx = pStore.index('seriesKeys');
  await new Promise<void>((resolve) => {
    const req = idx.openCursor(IDBKeyRange.only(seriesId));
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) {
        resolve();
        return;
      }
      const val = cur.value as PortraitCacheRecord;
      const remaining = (val.seriesKeys ?? [val.seriesId]).filter((k) => k !== seriesId);
      if (remaining.length === 0) {
        mem.portraits.delete(val.url);
        cur.delete();
      } else {
        val.seriesKeys = remaining;
        val.seriesId = remaining[0];
        cur.update(val);
      }
      cur.continue();
    };
    req.onerror = () => resolve();
  });
  await txDone(tx);
}
