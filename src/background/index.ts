import { extractCursorTargetFromOcr } from '../shared/ocrExtract';
import { detectReaderPage } from '../shared/pageDetect';
import { isAmbiguousTitle, normalizeName, normalizeSeriesKey } from '../shared/spot';
import { TelemetryRingBuffer } from '../shared/telemetry';
import {
  DEFAULT_SETTINGS,
  getProviderDisplayName,
  isOpenRouterUrl,
  normalizeSettingsProviders,
  resolveProviderChain,
  type ExtMessage,
  type LocalSearchResult,
  type LookupResponse,
  type OcrTextItem,
  type PortLookupEvent,
  type PortLookupRequest,
  type ReaderTabState,
  type RosterEntry,
  type Settings,
  type Spot,
} from '../shared/types';
import {
  clearPortraitFlightCaches,
  ensureSeriesRoster,
  getOrDownloadPortrait,
  isPortraitEligible,
  lookupCharacterPortraitDetailed,
  matchRosterCharacterDetailed,
  prewarmSeriesRoster,
} from './characterPortrait';
import { addReticleToCropDataUrl, captureAndCropInSw, type SwCropOutput } from './cropper';
import { clearSeries, getCachedPortrait, getSeries, getSeriesRoster, listSeries, openDb, upsertSeries } from './db';
import {
  clearModelCooldowns,
  OpenRouterProvider,
  RateLimitError,
  resolveOpenRouterBase,
  verifyOpenRouterKey,
} from './openrouter';

let dbPromise: Promise<IDBDatabase> | null = null;
function getDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = openDb()
      .then((db) => {
        db.onclose = () => {
          dbPromise = null;
        };
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        return db;
      })
      .catch((err) => {
        dbPromise = null;
        throw err;
      });
  }
  return dbPromise;
}

let cachedSettings: Settings | null = null;
let migratedDeepSeekV41Persisted = false;

function mergeEnabledHosts(stored?: string[]): string[] {
  return Array.from(new Set([...DEFAULT_SETTINGS.enabledHosts, ...(Array.isArray(stored) ? stored : [])]));
}

if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && changes.settings?.newValue) {
      const next = changes.settings.newValue as Partial<Settings> & { migratedDeepSeekV41?: boolean };
      if (next.migratedDeepSeekV41) migratedDeepSeekV41Persisted = true;
      cachedSettings = normalizeSettingsProviders({
        ...next,
        enabledHosts: mergeEnabledHosts(next.enabledHosts),
      });
    }
  });
}

async function getSettings(): Promise<Settings> {
  if (cachedSettings) return cachedSettings;
  const res = await chrome.storage.local.get('settings');
  const raw = (res.settings ?? {}) as Partial<Settings> & {
    indexModel?: string;
    migratedPaidCheap2026?: boolean;
    migratedDeepSeekV41?: boolean;
  };
  const normalized = normalizeSettingsProviders({
    ...raw,
    enabledHosts: mergeEnabledHosts(raw.enabledHosts),
  });
  const needsMigrationCheck = !raw.migratedDeepSeekV41 && !migratedDeepSeekV41Persisted;
  if (needsMigrationCheck && normalized.providers?.openrouter) {
    const legacyModels = new Set([
      'meta-llama/llama-3.3-70b-instruct',
      'meta-llama/llama-4-scout',
      'nvidia/nemotron-3.5-super-vl:free',
      'google/gemma-4-26b-a4b-it:free',
      'openrouter/free',
      'qwen/qwen4-35b-a3b',
    ]);
    const orSlot = normalized.providers.openrouter;
    if (legacyModels.has(orSlot.synopsisModel)) {
      orSlot.synopsisModel = DEFAULT_SETTINGS.synopsisModel;
    }
    if (legacyModels.has(orSlot.visionModel)) {
      orSlot.visionModel = DEFAULT_SETTINGS.visionModel;
    }
  }
  const loaded = normalizeSettingsProviders(normalized);
  cachedSettings = loaded;
  if (needsMigrationCheck) {
    migratedDeepSeekV41Persisted = true;
    void chrome.storage.local
      .set({ settings: { ...loaded, migratedPaidCheap2026: true, migratedDeepSeekV41: true } })
      .catch(() => {});
  } else if (raw.migratedDeepSeekV41) {
    migratedDeepSeekV41Persisted = true;
  }
  return loaded;
}

async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const prev = await getSettings();
  const mergedProviders = patch.providers
    ? {
        openrouter: { ...prev.providers!.openrouter, ...patch.providers.openrouter },
        opencode_zen: { ...prev.providers!.opencode_zen, ...patch.providers.opencode_zen },
        custom: { ...prev.providers!.custom, ...patch.providers.custom },
      }
    : prev.providers;
  const next = normalizeSettingsProviders({
    ...prev,
    ...patch,
    providers: mergedProviders,
    enabledHosts: mergeEnabledHosts(patch.enabledHosts ?? prev.enabledHosts),
  });
  cachedSettings = next;
  migratedDeepSeekV41Persisted = true;
  await chrome.storage.local.set({ settings: { ...next, migratedPaidCheap2026: true, migratedDeepSeekV41: true } });
  return next;
}

interface StickyOverride {
  seriesId: string;
  seriesTitle: string;
}

async function getStickyOverride(hostSlugKey: string): Promise<StickyOverride | undefined> {
  try {
    const res = await chrome.storage.local.get('stickyOverrides');
    const map = res?.stickyOverrides as Record<string, StickyOverride> | undefined;
    return map?.[hostSlugKey];
  } catch {
    return undefined;
  }
}

async function putStickyOverride(hostSlugKey: string, val: StickyOverride): Promise<void> {
  try {
    const res = await chrome.storage.local.get('stickyOverrides');
    const map = (res?.stickyOverrides as Record<string, StickyOverride> | undefined) ?? {};
    await chrome.storage.local.set({ stickyOverrides: { ...map, [hostSlugKey]: val } });
  } catch {
    // ignore
  }
}

export async function resolveSpoilerShieldEnabled(seriesId: string, hasTimeskipTag?: boolean): Promise<boolean> {
  if (!seriesId) return false;
  try {
    const res = await chrome.storage.local.get('spoilerShields');
    const map = res?.spoilerShields as Record<string, boolean> | undefined;
    if (map && typeof map[seriesId] === 'boolean') return map[seriesId];
  } catch {
    // ignore
  }
  return Boolean(hasTimeskipTag);
}

async function setSpoilerShieldEnabled(seriesId: string, enabled: boolean): Promise<void> {
  try {
    const res = await chrome.storage.local.get('spoilerShields');
    const map = (res?.spoilerShields as Record<string, boolean> | undefined) ?? {};
    await chrome.storage.local.set({ spoilerShields: { ...map, [seriesId]: enabled } });
  } catch {
    // ignore
  }
}

function isHostEnabled(host: string, enabledHosts: string[]): boolean {
  const clean = host.toLowerCase().replace(/^www\./, '');
  return enabledHosts.some((h) => clean === h || clean.endsWith(`.${h}`));
}

interface TabReaderEntry {
  seriesId: string;
  seriesTitle: string;
  ch: number;
  host: string;
}

const tabReaderMap = new Map<number, TabReaderEntry>();
const telemetry = new TelemetryRingBuffer(100);
// Ephemeral session cache keyed by `${seriesId}::${normName}::ch${ch}` — instant on repeat hover in SAME chapter, fresh on new chapters!
const chapterSynopsisSessionCache = new Map<string, string>();
const MAX_SESSION_SYNOPSES = 120;

function getSessionSynopsis(seriesId: string, name: string, ch: number): string | undefined {
  const key = `${seriesId}::${normalizeName(name)}::ch${ch}`;
  return chapterSynopsisSessionCache.get(key);
}

function setSessionSynopsis(seriesId: string, name: string, ch: number, bio: string): void {
  if (!bio) return;
  const key = `${seriesId}::${normalizeName(name)}::ch${ch}`;
  chapterSynopsisSessionCache.delete(key);
  chapterSynopsisSessionCache.set(key, bio);
  if (chapterSynopsisSessionCache.size > MAX_SESSION_SYNOPSES) {
    const oldest = chapterSynopsisSessionCache.keys().next().value;
    if (oldest !== undefined) chapterSynopsisSessionCache.delete(oldest);
  }
}

let lastCaptureAt = 0;
let lastTlsWarmAt = 0;
let captureQueue: Promise<unknown> = Promise.resolve();
let sessionHydrated = false;
let sessionHydratePromise: Promise<void> | null = null;

function prewarmApiTls(settings: Settings): void {
  const chain = resolveProviderChain(settings);
  if (chain.length === 0) return;
  const now = Date.now();
  if (now - lastTlsWarmAt < 4 * 60 * 1000) return;
  lastTlsWarmAt = now;
  for (const ep of chain) {
    void fetch(`${ep.apiBase}/models?limit=1`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(4000),
    }).catch(() => {});
  }
}

async function captureTabCropInSw(
  windowId: number,
  vp: { clientX: number; clientY: number; viewW: number; viewH: number; dpr: number }
): Promise<SwCropOutput> {
  return enqueueCapture(async () => {
    const gap = Date.now() - lastCaptureAt;
    if (lastCaptureAt > 0 && gap < 480) {
      await new Promise((r) => setTimeout(r, 480 - gap));
    }
    const grab = async () => {
      lastCaptureAt = Date.now();
      return chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 82 });
    };
    let dataUrl: string;
    try {
      dataUrl = await grab();
    } catch (err) {
      if (err instanceof Error && /MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/i.test(err.message)) {
        await new Promise((r) => setTimeout(r, 360));
        dataUrl = await grab();
      } else {
        throw err;
      }
    }
    return captureAndCropInSw(dataUrl, vp.clientX, vp.clientY, vp.viewW, vp.viewH, vp.dpr, 384);
  });
}

// Local Offscreen PP-OCRv5 state
let offscreenCreatePromise: Promise<boolean> | null = null;
let ocrState: { status: 'idle' | 'loading' | 'ready' | 'error'; initMs?: number; error?: string } = {
  status: 'idle',
};

async function ensureOffscreenDocument(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.offscreen?.createDocument) return false;
  try {
    if (typeof chrome.runtime.getContexts === 'function') {
      const existing = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT' as chrome.runtime.ContextType],
      });
      if (existing.length > 0) return true;
    }
  } catch {
    // proceed to create
  }

  if (!offscreenCreatePromise) {
    offscreenCreatePromise = chrome.offscreen
      .createDocument({
        url: 'offscreen.html',
        reasons: [chrome.offscreen.Reason.WORKERS],
        justification: 'Run local ONNX PP-OCRv6 Small text recognition on manga crops.',
      })
      .then(() => true)
      .catch((err) => {
        // Ignore "single offscreen document" race error
        if (err instanceof Error && /single offscreen/i.test(err.message)) return true;
        return false;
      })
      .finally(() => {
        offscreenCreatePromise = null;
      });
  }
  return offscreenCreatePromise;
}

async function sendToOffscreen<T>(msg: ExtMessage): Promise<T> {
  try {
    return (await chrome.runtime.sendMessage(msg)) as T;
  } catch (err) {
    if (err instanceof Error && /receiving end does not exist/i.test(err.message)) {
      await new Promise((r) => setTimeout(r, 120));
      return (await chrome.runtime.sendMessage(msg)) as T;
    }
    throw err;
  }
}

async function warmupOffscreenOcr(): Promise<void> {
  if (ocrState.status === 'ready' || ocrState.status === 'loading') return;
  const ok = await ensureOffscreenDocument();
  if (!ok) {
    ocrState = { status: 'error', error: 'Offscreen API unavailable' };
    return;
  }
  ocrState = { status: 'loading' };
  try {
    const res = await sendToOffscreen<{ ready?: boolean; initMs?: number; error?: string }>({
      type: 'OFFSCREEN_OCR_WARMUP',
      target: 'offscreen',
    });
    if (res?.ready) {
      ocrState = { status: 'ready', initMs: res.initMs };
    } else {
      ocrState = { status: 'error', error: res?.error || 'Init failed' };
    }
  } catch (err) {
    ocrState = { status: 'error', error: err instanceof Error ? err.message : 'Warmup failed' };
  }
}

async function runOffscreenOcr(imageDataUrl: string): Promise<{ items: OcrTextItem[]; elapsedMs: number } | null> {
  const ok = await ensureOffscreenDocument();
  if (!ok) return null;
  try {
    const res = await sendToOffscreen<{ items?: OcrTextItem[]; elapsedMs?: number; error?: string }>({
      type: 'OFFSCREEN_OCR_RUN',
      target: 'offscreen',
      imageDataUrl,
    });
    if (!res || !Array.isArray(res.items)) return null;
    if (ocrState.status !== 'ready') ocrState = { status: 'ready' };
    return { items: res.items, elapsedMs: res.elapsedMs ?? 0 };
  } catch {
    return null;
  }
}

async function ensureSessionState(): Promise<void> {
  if (sessionHydrated) return;
  if (!sessionHydratePromise) {
    sessionHydratePromise = (async () => {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.session) {
          const res = await chrome.storage.session.get(['tabReaderEntries', 'telemetryState']);
          if (Array.isArray(res.tabReaderEntries)) {
            for (const [k, v] of res.tabReaderEntries as Array<[number, TabReaderEntry]>) {
              if (typeof k === 'number' && v) tabReaderMap.set(k, v);
            }
          }
          if (res.telemetryState) telemetry.load(res.telemetryState as Parameters<typeof telemetry.load>[0]);
          void chrome.storage.session.remove('cooldownUntil').catch(() => {});
        }
      } catch {
        // ignore
      }
      sessionHydrated = true;
    })();
  }
  await sessionHydratePromise;
}

function persistSessionState(): void {
  if (typeof chrome === 'undefined' || !chrome.storage?.session) return;
  void chrome.storage.session
    .set({
      cooldownUntil: 0,
      tabReaderEntries: Array.from(tabReaderMap.entries()),
      telemetryState: telemetry.serialize(),
    })
    .catch(() => {});
}

function enqueueCapture<T>(task: () => Promise<T>): Promise<T> {
  const next = captureQueue.then(task, task);
  captureQueue = next.catch(() => {});
  return next;
}

export function formatChapterContext(ch: number): string {
  return Number.isFinite(ch) && ch > 0 ? `Ch. 1–${ch}` : 'Early series';
}

export interface BuildMatchParams {
  seriesId: string;
  charId: string;
  queryName: string;
  headline: string;
  bio: string;
  otherNames: string[];
  spot: Spot;
  portrait?: { dataUrl: string; source: 'AniList' | 'MAL' } | null;
  portraitBlockedReason?: 'spoiler_alias' | 'ambiguous' | 'shield';
  portraitShielded?: boolean;
}

export function buildMatchResponse(p: BuildMatchParams): LookupResponse {
  return {
    status: 'match',
    queryName: p.queryName,
    otherNames: p.otherNames,
    candidates: [
      {
        charId: p.charId,
        canonicalName: p.headline,
        bio: p.bio,
        chapterContext: formatChapterContext(p.spot.ch),
        portraits: p.portrait ? [{ ch: p.spot.ch, dataUrl: p.portrait.dataUrl, source: p.portrait.source }] : [],
        ...(p.portraitBlockedReason ? { portraitBlockedReason: p.portraitBlockedReason } : {}),
        ...(p.portraitShielded ? { portraitShielded: true } : {}),
      },
    ],
    currentCh: p.spot.ch,
  };
}

async function syncDynamicContentScripts(enabledHosts: string[]): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.scripting?.registerContentScripts) return;
  const matches: string[] = [];
  for (const h of enabledHosts) {
    const clean = h.toLowerCase().replace(/^www\./, '').trim();
    if (!clean) continue;
    matches.push(`https://${clean}/*`, `https://*.${clean}/*`, `http://${clean}/*`, `http://*.${clean}/*`);
  }
  try {
    await chrome.scripting.unregisterContentScripts({ ids: ['manga-lens-reader'] }).catch(() => {});
    if (matches.length > 0) {
      await chrome.scripting.registerContentScripts([
        {
          id: 'manga-lens-reader',
          js: ['content.js'],
          matches,
          runAt: 'document_start',
        },
      ]);
    }
  } catch {
    // ignore
  }
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    clearModelCooldowns();
    persistSessionState();
    void getSettings().then((s) => syncDynamicContentScripts(s.enabledHosts));
  });
}
if (typeof chrome !== 'undefined' && chrome.runtime?.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    void getSettings().then((s) => syncDynamicContentScripts(s.enabledHosts));
  });
}
if (typeof chrome !== 'undefined' && chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    tabReaderMap.delete(tabId);
    persistSessionState();
  });
}

async function resolveAndStreamCharacter(opts: {
  db: IDBDatabase;
  settings: Settings;
  reqId: string;
  seriesId: string;
  seriesTitle: string;
  spot: Spot;
  queryName: string;
  matchedEntry: RosterEntry | null;
  otherNames: string[];
  bubbleText: string;
  roster: RosterEntry[];
  shieldEnabled: boolean;
  ocrUnverified?: boolean;
  tStart: number;
  ocrMs: number;
  path: 'local' | 'vision' | 'cache';
  signal: AbortSignal;
  safePost: (ev: PortLookupEvent) => void;
}): Promise<void> {
  const { db, settings, reqId, seriesId, seriesTitle, spot, queryName, bubbleText, roster, shieldEnabled, signal, safePost } = opts;

  if (isAmbiguousTitle(queryName)) {
    safePost({
      type: 'STAGE_ERROR',
      reqId,
      response: {
        status: 'ambiguous',
        queryName,
        message: `"${queryName}" is a title/role rather than a unique character name.`,
      },
    });
    return;
  }

  const detail = opts.matchedEntry
    ? matchRosterCharacterDetailed([opts.matchedEntry.name, queryName], roster, { allowPlaceholder: true }) ?? {
        entry: opts.matchedEntry,
        matchVia: 'full' as const,
        score: 100,
        tied: false,
        alternateMatches: [],
        hitSpoilerAlt: false,
      }
    : matchRosterCharacterDetailed([queryName], roster, { allowPlaceholder: true });

  const eligibility = detail ? isPortraitEligible(detail) : { eligible: true };
  const canonicalName = detail && !detail.hitSpoilerAlt ? detail.entry.name : queryName;
  const referenceBio = detail?.entry.description ?? '';

  const altTabNames = (detail?.alternateMatches ?? []).map((e) => e.name);
  const mergedOtherNames = Array.from(
    new Set(
      [...altTabNames, ...opts.otherNames].filter(
        (n) => normalizeName(n) && normalizeName(n) !== normalizeName(canonicalName) && normalizeName(n) !== normalizeName(queryName)
      )
    )
  ).slice(0, 5);

  // Instant 0ms portrait check from prewarmed RAM/IDB cache
  let prewarmedPortrait: { dataUrl: string; source: 'AniList' | 'MAL' } | null = null;
  if (eligibility.eligible && detail?.entry.imageUrl) {
    const hit = await getCachedPortrait(db, detail.entry.imageUrl);
    if (hit) {
      prewarmedPortrait = { dataUrl: hit.dataUrl, source: detail.entry.source };
    }
  }

  const initialCharId = `${seriesId}::${normalizeName(canonicalName)}`;
  const cachedBio =
    getSessionSynopsis(seriesId, canonicalName, spot.ch) ??
    (normalizeName(queryName) !== normalizeName(canonicalName)
      ? getSessionSynopsis(seriesId, queryName, spot.ch)
      : undefined);
  const isShielded = Boolean(shieldEnabled && prewarmedPortrait);

  // STAGE 1: Paint card IMMEDIATELY with name + prewarmed portrait + Ch. 1–N badge!
  safePost({
    type: 'STAGE_MATCH',
    reqId,
    response: buildMatchResponse({
      seriesId,
      charId: initialCharId,
      queryName,
      headline: canonicalName,
      bio: cachedBio ?? '',
      otherNames: mergedOtherNames,
      spot,
      portrait: prewarmedPortrait,
      portraitBlockedReason: eligibility.reason,
      portraitShielded: isShielded,
    }),
    bioPending: !cachedBio,
  });

  // STAGE 2: Fetch portrait (if not prewarmed) AND stream Chapter 1→N synopsis.
  // If we already have a cached roster bio, run both in parallel (0ms wait).
  // If the character will actually run a remote AniList/MAL lookup and lacks a bio, await portraitTask first so the LLM receives any bio & fuller canonical name.
  const willRunRemoteLookup =
    !prewarmedPortrait && eligibility.eligible && (!detail || !detail.entry.imageUrl);
  const portraitTask =
    prewarmedPortrait || !eligibility.eligible
      ? Promise.resolve({ portrait: null, referenceBio, matchedName: null as string | null })
      : (async () => {
          const pStart = performance.now();
          // If roster entry already has imageUrl, download it directly first (fastest!)
          if (detail?.entry.imageUrl) {
            const dl = await getOrDownloadPortrait(db, seriesId, detail.entry.imageUrl);
            if (dl && !signal.aborted) {
              safePost({
                type: 'STAGE_PORTRAIT',
                reqId,
                portrait: { ch: spot.ch, dataUrl: dl.dataUrl, source: detail.entry.source },
              });
              return {
                portrait: { dataUrl: dl.dataUrl, source: detail.entry.source },
                referenceBio,
                matchedName: detail.entry.name,
                portraitMs: performance.now() - pStart,
              };
            }
          }
          // Otherwise run full AniList char search + Jikan MAL fallback (fetches both portrait & bio)
          const fullDetail = await lookupCharacterPortraitDetailed(
            db,
            seriesId,
            seriesTitle,
            Array.from(new Set([canonicalName, queryName]))
          );
          if (fullDetail.portrait && !signal.aborted) {
            safePost({
              type: 'STAGE_PORTRAIT',
              reqId,
              portrait: {
                ch: spot.ch,
                dataUrl: fullDetail.portrait.dataUrl,
                source: fullDetail.portrait.source,
              },
            });
          }
          return {
            portrait: fullDetail.portrait
              ? { dataUrl: fullDetail.portrait.dataUrl, source: fullDetail.portrait.source }
              : null,
            referenceBio: fullDetail.referenceBio || referenceBio,
            matchedName: fullDetail.matchedName,
            portraitMs: performance.now() - pStart,
          };
        })();

  const shouldWaitForBio = !cachedBio && !referenceBio && willRunRemoteLookup;
  const providerChain = resolveProviderChain(settings);
  const providerLabel = getProviderDisplayName(providerChain[0]?.apiBase ?? settings.apiBase);
  let ttftMs = 0;
  let portraitDelivered = Boolean(prewarmedPortrait);
  const latePortraitTasks: Promise<unknown>[] = [];
  const synopsisTask = cachedBio
    ? Promise.resolve(cachedBio)
    : (async () => {
        let effectiveBio = referenceBio;
        let effectiveName = canonicalName;
        let resolvedCachedBio: string | undefined;
        if (shouldWaitForBio) {
          const pRes = await portraitTask.catch(() => ({ portrait: null, referenceBio, matchedName: null }));
          if (signal.aborted) return '';
          if (pRes.portrait) portraitDelivered = true;
          if (pRes.referenceBio) effectiveBio = pRes.referenceBio;
          const nextName = pRes.matchedName?.trim();
          const nameChanged = Boolean(
            nextName && normalizeName(nextName) && normalizeName(nextName) !== normalizeName(canonicalName)
          );
          if (nameChanged && nextName) {
            effectiveName = nextName;
            resolvedCachedBio = getSessionSynopsis(seriesId, effectiveName, spot.ch);
            const effectivePortrait = pRes.portrait
              ? { dataUrl: pRes.portrait.dataUrl, source: pRes.portrait.source }
              : prewarmedPortrait;
            const effectiveOtherNames = mergedOtherNames.filter(
              (n) => normalizeName(n) !== normalizeName(effectiveName)
            );
            safePost({
              type: 'STAGE_MATCH',
              reqId,
              response: buildMatchResponse({
                seriesId,
                charId: initialCharId,
                queryName,
                headline: effectiveName,
                bio: resolvedCachedBio ?? '',
                otherNames: effectiveOtherNames,
                spot,
                portrait: effectivePortrait,
                portraitBlockedReason: eligibility.reason,
                portraitShielded: Boolean(shieldEnabled && effectivePortrait),
              }),
              bioPending: !resolvedCachedBio && Boolean(providerChain.length > 0 || effectiveBio),
            });
            if (resolvedCachedBio) {
              setSessionSynopsis(seriesId, canonicalName, spot.ch, resolvedCachedBio);
              if (normalizeName(queryName) !== normalizeName(canonicalName)) {
                setSessionSynopsis(seriesId, queryName, spot.ch, resolvedCachedBio);
              }
              safePost({ type: 'STAGE_BIO', reqId, bio: resolvedCachedBio });
              return resolvedCachedBio;
            }
          }
        }
        if (providerChain.length === 0) {
          const msg = effectiveBio
            ? effectiveBio.slice(0, 220)
            : `Add your ${providerLabel} key in the Manga Lens popup for Chapter 1–N synopses.`;
          safePost({ type: 'STAGE_BIO', reqId, bio: msg });
          return msg;
        }
        let gotFirstToken = false;
        let correctedNameApplied = effectiveName;
        const allowOcrCorrection = Boolean(opts.ocrUnverified || !detail);
        let finalBio = '';
        let lastErr: unknown = null;

        for (let i = 0; i < providerChain.length; i++) {
          const ep = providerChain[i];
          const provider = new OpenRouterProvider(ep.apiKey, ep.apiBase);
          telemetry.incrementApiCall();
          let streamedAnyOnAttempt = false;
          try {
            finalBio = await provider.streamChapterSynopsis({
              seriesTitle,
              characterName: effectiveName,
              currentCh: spot.ch,
              referenceBio: effectiveBio,
              bubbleText,
              ocrUnverified: allowOcrCorrection,
              model: ep.synopsisModel,
              signal,
              onCorrectedName: (nextName) => {
                if (signal.aborted) return;
                const cleaned = nextName.trim();
                if (!cleaned || normalizeName(cleaned) === normalizeName(correctedNameApplied)) return;
                const corrDetail = matchRosterCharacterDetailed([cleaned], roster, { allowPlaceholder: true });
                const corrElig = corrDetail ? isPortraitEligible(corrDetail) : { eligible: true };
                if (corrDetail?.hitSpoilerAlt) return;
                correctedNameApplied = corrDetail ? corrDetail.entry.name : cleaned;
                const nextOthers = mergedOtherNames.filter(
                  (n) => normalizeName(n) !== normalizeName(correctedNameApplied)
                );
                safePost({
                  type: 'STAGE_MATCH',
                  reqId,
                  response: buildMatchResponse({
                    seriesId,
                    charId: initialCharId,
                    queryName,
                    headline: correctedNameApplied,
                    bio: '',
                    otherNames: nextOthers,
                    spot,
                    portrait: null,
                    portraitBlockedReason: corrElig.reason,
                  }),
                  bioPending: true,
                });
                if (!portraitDelivered && corrElig.eligible) {
                  latePortraitTasks.push(
                    (async () => {
                      if (corrDetail?.entry.imageUrl) {
                        const dl = await getOrDownloadPortrait(db, seriesId, corrDetail.entry.imageUrl);
                        if (dl && !signal.aborted && !portraitDelivered) {
                          portraitDelivered = true;
                          safePost({
                            type: 'STAGE_PORTRAIT',
                            reqId,
                            portrait: { ch: spot.ch, dataUrl: dl.dataUrl, source: corrDetail.entry.source },
                          });
                          return;
                        }
                      }
                      const full = await lookupCharacterPortraitDetailed(db, seriesId, seriesTitle, [correctedNameApplied]);
                      if (full.portrait && !signal.aborted && !portraitDelivered) {
                        portraitDelivered = true;
                        safePost({
                          type: 'STAGE_PORTRAIT',
                          reqId,
                          portrait: { ch: spot.ch, dataUrl: full.portrait.dataUrl, source: full.portrait.source },
                        });
                      }
                    })().catch(() => {})
                  );
                }
              },
              onDelta: (delta, full) => {
                streamedAnyOnAttempt = true;
                if (!gotFirstToken) {
                  gotFirstToken = true;
                  ttftMs = performance.now() - opts.tStart;
                }
                safePost({ type: 'STAGE_BIO_DELTA', reqId, delta, fullBio: full });
              },
            });
            lastErr = null;
            if (finalBio || i === providerChain.length - 1 || signal.aborted) break;
          } catch (err) {
            lastErr = err;
            if (signal.aborted || streamedAnyOnAttempt || i === providerChain.length - 1) {
              throw err;
            }
          }
        }
        if (lastErr) throw lastErr;
        if (!signal.aborted) {
          const clean = finalBio || `Not enough verified info on ${correctedNameApplied} yet.`;
          setSessionSynopsis(seriesId, canonicalName, spot.ch, clean);
          if (normalizeName(correctedNameApplied) !== normalizeName(canonicalName)) {
            setSessionSynopsis(seriesId, correctedNameApplied, spot.ch, clean);
          }
          if (normalizeName(effectiveName) !== normalizeName(canonicalName)) {
            setSessionSynopsis(seriesId, effectiveName, spot.ch, clean);
          }
          if (normalizeName(queryName) !== normalizeName(canonicalName)) {
            setSessionSynopsis(seriesId, queryName, spot.ch, clean);
          }
          safePost({ type: 'STAGE_BIO', reqId, bio: clean });
          return clean;
        }
        return finalBio;
      })();

  await Promise.all([portraitTask, synopsisTask]);
  if (latePortraitTasks.length > 0) {
    await Promise.allSettled(latePortraitTasks);
  }

  void upsertSeries(db, seriesId, seriesTitle, { highestCh: spot.ch }).catch(() => {});

  telemetry.pushSample({
    ts: Date.now(),
    triggerToCropMs: 0,
    cropToIpcMs: 0,
    ipcToTtftMs: ttftMs || opts.ocrMs,
    ipcToNameMs: opts.ocrMs,
    totalMs: performance.now() - opts.tStart,
    portraitMs: 0,
    path: cachedBio ? 'cache' : opts.path,
  });
  persistSessionState();
}

async function handlePortLookup(
  port: chrome.runtime.Port,
  req: PortLookupRequest,
  controllers: Map<string, AbortController>
): Promise<void> {
  if (req.type === 'CANCEL_LOOKUP') {
    const existing = controllers.get(req.reqId);
    if (existing) {
      existing.abort('cancelled');
      controllers.delete(req.reqId);
    }
    return;
  }

  const controller = new AbortController();
  controllers.set(req.reqId, controller);
  const safePost = (ev: PortLookupEvent) => {
    try {
      if (!controller.signal.aborted) port.postMessage(ev);
    } catch {
      controller.abort('port_closed');
    }
  };

  try {
    await ensureSessionState();
    const tStart = performance.now();
    const [db, settings] = await Promise.all([getDb(), getSettings()]);

    const series = await getSeries(db, req.seriesId);
    const seriesTitle = req.seriesTitle || series?.title || req.seriesId;

    if (req.type === 'START_NAME_LOOKUP') {
      const rosterRec =
        (await getSeriesRoster(db, req.seriesId)) ?? (await ensureSeriesRoster(db, req.seriesId, seriesTitle));
      const roster = rosterRec?.roster ?? [];
      const shieldEnabled = await resolveSpoilerShieldEnabled(
        req.seriesId,
        rosterRec?.hasTimeskipTag ?? series?.hasTimeskipTag
      );
      await resolveAndStreamCharacter({
        db,
        settings,
        reqId: req.reqId,
        seriesId: req.seriesId,
        seriesTitle,
        spot: req.spot,
        queryName: req.name,
        matchedEntry: null,
        otherNames: req.otherNames ?? [],
        bubbleText: '',
        roster,
        shieldEnabled,
        tStart,
        ocrMs: 0,
        path: 'local',
        signal: controller.signal,
        safePost,
      });
      safePost({ type: 'STAGE_DONE', reqId: req.reqId });
      return;
    }

    // START_CROP_LOOKUP: Start roster lookup AND crop+OCR IN PARALLEL (eliminates cold-start serialization!)
    const rosterPromise = getSeriesRoster(db, req.seriesId).then(
      (cached) => cached ?? ensureSeriesRoster(db, req.seriesId, seriesTitle)
    );

    let cleanCropDataUrl = req.cleanCropDataUrl ?? '';
    let reticleCropDataUrl = req.reticleCropDataUrl ?? '';
    let lazyReticleGetter: (() => Promise<string>) | null = null;

    if (!cleanCropDataUrl && req.captureViewport) {
      const winId = port.sender?.tab?.windowId ?? chrome.windows.WINDOW_ID_CURRENT;
      const cap = await captureTabCropInSw(winId, req.captureViewport);
      if (controller.signal.aborted) return;
      if (!req.forceVision && !cap.hasLikelyText) {
        safePost({
          type: 'STAGE_NO_NAME',
          reqId: req.reqId,
          message: 'No text found here. Type any character name or retry with Vision.',
          canRetryVision: true,
        });
        safePost({ type: 'STAGE_DONE', reqId: req.reqId });
        return;
      }
      cleanCropDataUrl = cap.cleanCropDataUrl;
      lazyReticleGetter = cap.getReticleCropDataUrl;
    }

    if (!cleanCropDataUrl) {
      safePost({
        type: 'STAGE_ERROR',
        reqId: req.reqId,
        response: { status: 'error', message: 'Unable to capture manga region.' },
      });
      safePost({ type: 'STAGE_DONE', reqId: req.reqId });
      return;
    }

    // Run Local PP-OCRv6 Small in parallel with any pending AniList roster fetch!
    const ocrPromise =
      settings.enableLocalOcr !== false && !req.forceVision
        ? runOffscreenOcr(cleanCropDataUrl)
        : Promise.resolve(null);

    const [rosterRec, ocrOut] = await Promise.all([rosterPromise, ocrPromise]);
    if (controller.signal.aborted) return;

    const roster = rosterRec?.roster ?? [];
    const shieldEnabled = await resolveSpoilerShieldEnabled(
      req.seriesId,
      rosterRec?.hasTimeskipTag ?? series?.hasTimeskipTag
    );

    let hoveredName: string | null = null;
    let matchedEntry: RosterEntry | null = null;
    let otherNames: string[] = [];
    let bubbleText = '';
    let ocrFallbackName: string | null = null;
    let ocrFallbackOtherNames: string[] = [];
    let ocrBubbleWords: string[] = [];
    let ocrUnverified = false;
    let visionRan = false;
    let path: 'local' | 'vision' = 'local';
    let ocrMs = 0;

    if (ocrOut) {
      ocrMs = ocrOut.elapsedMs;
      const extracted = extractCursorTargetFromOcr(ocrOut.items, 192, 192, roster);
      bubbleText = extracted.bubbleText;
      ocrFallbackName = extracted.hoveredName;
      ocrFallbackOtherNames = extracted.otherNames;
      ocrBubbleWords = extracted.bubbleWords;
      if (extracted.hoveredName && extracted.highConfidence) {
        hoveredName = extracted.hoveredName;
        matchedEntry = extracted.matchedRosterEntry;
        otherNames = extracted.otherNames;
        ocrUnverified = !extracted.matchedRosterEntry;
      }
    }

    // Fallback to configured Vision AI (with automatic primary -> fallback provider failover) when local OCR isn't high-confidence
    const providerChain = resolveProviderChain(settings);
    if (!hoveredName) {
      if (providerChain.length === 0) {
        if (ocrFallbackName) {
          hoveredName = ocrFallbackName;
          otherNames = ocrFallbackOtherNames;
          ocrUnverified = true;
        } else {
          const providerLabel = getProviderDisplayName(settings.apiBase);
          safePost({
            type: 'STAGE_NO_NAME',
            reqId: req.reqId,
            message: `Type any name, or add your ${providerLabel} key for AI lookups.`,
            canRetryVision: false,
            bubbleText,
            suggestedWords: ocrBubbleWords,
          });
          safePost({ type: 'STAGE_DONE', reqId: req.reqId });
          return;
        }
      } else {
        if (!reticleCropDataUrl) {
          reticleCropDataUrl = lazyReticleGetter
            ? await lazyReticleGetter()
            : await addReticleToCropDataUrl(cleanCropDataUrl);
        }
        if (controller.signal.aborted) return;

        visionRan = true;
        let lastVisionErr: unknown = null;
        for (let i = 0; i < providerChain.length; i++) {
          const ep = providerChain[i];
          const provider = new OpenRouterProvider(ep.apiKey, ep.apiBase);
          telemetry.incrementApiCall();
          try {
            const vis = await provider.identifyCursorNameVision({
              reticleCropDataUrl,
              seriesTitle,
              model: ep.visionModel,
              signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            ocrMs = Math.round(performance.now() - tStart);
            hoveredName = vis.hovered_name ?? vis.other_names[0] ?? null;
            if (hoveredName) {
              path = 'vision';
              otherNames = vis.other_names;
            }
            bubbleText = vis.bubble_text || bubbleText;
            lastVisionErr = null;
            break;
          } catch (visErr) {
            lastVisionErr = visErr;
            if (controller.signal.aborted) throw visErr;
          }
        }
        if (lastVisionErr && !ocrFallbackName) {
          throw lastVisionErr;
        }

        if (!hoveredName && ocrFallbackName) {
          hoveredName = ocrFallbackName;
          otherNames = ocrFallbackOtherNames;
          ocrUnverified = true;
          path = 'local';
        }
      }
    }

    if (!hoveredName) {
      safePost({
        type: 'STAGE_NO_NAME',
        reqId: req.reqId,
        message: 'Type any character name (even rough spelling) to ask AI.',
        canRetryVision: !visionRan,
        bubbleText,
        suggestedWords: ocrBubbleWords,
      });
      safePost({ type: 'STAGE_DONE', reqId: req.reqId });
      return;
    }

    await resolveAndStreamCharacter({
      db,
      settings,
      reqId: req.reqId,
      seriesId: req.seriesId,
      seriesTitle,
      spot: req.spot,
      queryName: hoveredName,
      matchedEntry,
      otherNames,
      bubbleText,
      roster,
      shieldEnabled,
      ocrUnverified,
      tStart,
      ocrMs,
      path,
      signal: controller.signal,
      safePost,
    });
    safePost({ type: 'STAGE_DONE', reqId: req.reqId });
  } catch (err) {
    if (controller.signal.aborted) return;
    if (err instanceof RateLimitError) {
      // Never lock out subsequent lookups globally — surface the exact provider error and let the user retry freely
      safePost({
        type: 'STAGE_ERROR',
        reqId: req.reqId,
        response: {
          status: 'rate_limited',
          message: err.message,
        },
      });
    } else {
      safePost({
        type: 'STAGE_ERROR',
        reqId: req.reqId,
        response: { status: 'error', message: err instanceof Error ? err.message : 'Lookup failed.' },
      });
    }
    safePost({ type: 'STAGE_DONE', reqId: req.reqId });
  } finally {
    controllers.delete(req.reqId);
  }
}

async function handleMessage(msg: ExtMessage, sender: chrome.runtime.MessageSender): Promise<unknown> {
  if ('target' in msg && msg.target === 'offscreen') return undefined;
  await ensureSessionState();

  switch (msg.type) {
    case 'GET_SETTINGS':
      return getSettings();

    case 'SAVE_SETTINGS': {
      const prev = await getSettings();
      const patch = { ...msg.settings };
      if (patch.apiBase !== undefined && patch.apiBase.trim()) {
        patch.apiBase = resolveOpenRouterBase(patch.apiBase);
      }
      if (patch.providers?.custom?.apiBase?.trim()) {
        patch.providers = {
          ...patch.providers,
          custom: {
            ...patch.providers.custom,
            apiBase: resolveOpenRouterBase(patch.providers.custom.apiBase),
          },
        };
      }
      const saved = await saveSettings(patch);
      if (
        saved.synopsisModel !== prev.synopsisModel ||
        saved.apiBase !== prev.apiBase ||
        saved.activeProvider !== prev.activeProvider ||
        saved.fallbackProvider !== prev.fallbackProvider
      ) {
        chapterSynopsisSessionCache.clear();
      }
      clearModelCooldowns();
      persistSessionState();
      if (msg.settings.enabledHosts) {
        await syncDynamicContentScripts(saved.enabledHosts);
      }
      if (saved.enableLocalOcr !== false) {
        void warmupOffscreenOcr();
      }
      return saved;
    }

    case 'TEST_API_KEY': {
      const settings = await getSettings();
      const apiBase = msg.apiBase !== undefined ? msg.apiBase : settings.apiBase;
      const res = await verifyOpenRouterKey(
        msg.apiKey.trim(),
        apiBase,
        msg.model || settings.synopsisModel
      );
      return res;
    }

    case 'CHECK_HOST_ENABLED': {
      const settings = await getSettings();
      return { enabled: isHostEnabled(msg.host, settings.enabledHosts), settings };
    }

    case 'ENABLE_HOST': {
      const clean = msg.host.toLowerCase().replace(/^www\./, '');
      const settings = await getSettings();
      if (!settings.enabledHosts.includes(clean)) {
        const next = await saveSettings({ enabledHosts: [...settings.enabledHosts, clean] });
        await syncDynamicContentScripts(next.enabledHosts);
      }
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
      if (activeTab?.id !== undefined && chrome.scripting?.executeScript) {
        await chrome.scripting
          .executeScript({ target: { tabId: activeTab.id }, files: ['content.js'] })
          .catch(() => {});
      }
      return { enabled: true };
    }

    case 'REGISTER_READER_PAGE': {
      const db = await getDb();
      let host = '';
      let pathname = '';
      try {
        const u = new URL(msg.url);
        host = u.hostname.toLowerCase().replace(/^www\./, '');
        pathname = u.pathname;
      } catch {
        return { detected: null };
      }

      const slugMatch = pathname.match(/\/(?:title|manga|comic|read)\/([^/]+)/i);
      const hostSlugKey = slugMatch?.[1] ? `${host}::${slugMatch[1]}` : `${host}::${normalizeSeriesKey(msg.title || pathname)}`;

      let detected =
        msg.seriesOverride && typeof msg.chOverride === 'number'
          ? {
              seriesId: normalizeSeriesKey(msg.seriesOverride),
              seriesTitle: msg.seriesOverride.trim(),
              ch: msg.chOverride,
              site: 'generic' as const,
            }
          : detectReaderPage(msg.url, msg.title, msg.ogTitle, msg.domHeading);

      if (!detected) return { detected: null };

      const isOverride = Boolean(msg.seriesOverride && typeof msg.chOverride === 'number');
      if (isOverride) {
        await putStickyOverride(hostSlugKey, { seriesId: detected.seriesId, seriesTitle: detected.seriesTitle });
        for (const k of chapterSynopsisSessionCache.keys()) {
          if (k.startsWith(`${detected.seriesId}::`)) chapterSynopsisSessionCache.delete(k);
        }
      } else {
        const sticky = await getStickyOverride(hostSlugKey);
        if (sticky) {
          detected = { ...detected, seriesId: sticky.seriesId, seriesTitle: sticky.seriesTitle };
        }
      }

      const existing = await getSeries(db, detected.seriesId);
      const effectiveTitle = isOverride ? detected.seriesTitle : existing?.title ?? detected.seriesTitle;
      await upsertSeries(db, detected.seriesId, effectiveTitle, { highestCh: detected.ch }).catch(() => {});

      const targetTabId = msg.tabId ?? sender.tab?.id;
      if (targetTabId !== undefined) {
        tabReaderMap.set(targetTabId, {
          seriesId: detected.seriesId,
          seriesTitle: effectiveTitle,
          ch: detected.ch,
          host,
        });
        persistSessionState();
      }

      // Warm up AniList 100-char roster+portraits, local PP-OCRv6 Small offscreen engine, AND provider TLS!
      void prewarmSeriesRoster(db, detected.seriesId, effectiveTitle, isOverride);
      void getSettings().then((s) => {
        prewarmApiTls(s);
        if (s.enableLocalOcr !== false) void warmupOffscreenOcr();
      });

      return { detected: { ...detected, seriesTitle: effectiveTitle } };
    }

    case 'GET_TAB_STATE': {
      const settings = await getSettings();
      let tabId = msg.tabId;
      let tabUrl = '';
      if (tabId === undefined) {
        const [active] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
        tabId = active?.id;
        tabUrl = active?.url ?? '';
      }
      const entry = tabId !== undefined ? tabReaderMap.get(tabId) : undefined;
      let host = entry?.host ?? '';
      if (!host && tabUrl) {
        try {
          host = new URL(tabUrl).hostname.toLowerCase().replace(/^www\./, '');
        } catch {
          host = '';
        }
      }
      const db = await getDb();
      const series = entry?.seriesId ? await getSeries(db, entry.seriesId) : undefined;
      const rosterRec = entry?.seriesId ? await getSeriesRoster(db, entry.seriesId) : undefined;
      const spoilerShieldEnabled = entry?.seriesId
        ? await resolveSpoilerShieldEnabled(entry.seriesId, rosterRec?.hasTimeskipTag ?? series?.hasTimeskipTag)
        : false;

      return {
        seriesId: entry?.seriesId ?? '',
        seriesTitle: entry?.seriesTitle ?? '',
        ch: entry?.ch ?? 0,
        enabledHost: host ? isHostEnabled(host, settings.enabledHosts) : false,
        host,
        rosterCount: rosterRec?.roster.length ?? 0,
        highestCh: series?.highestCh ?? entry?.ch ?? 0,
        cooldownUntil: 0,
        spoilerShieldEnabled,
      } satisfies ReaderTabState;
    }

    case 'GET_TELEMETRY':
      return telemetry.getSummary();

    case 'RECORD_TELEMETRY':
      telemetry.pushSample(msg.sample);
      persistSessionState();
      return { ok: true };

    case 'LIST_SERIES': {
      const db = await getDb();
      const all = await listSeries(db);
      return Promise.all(
        all.map(async (s) => {
          const r = await getSeriesRoster(db, s.id);
          return { ...s, rosterCount: r?.roster.length ?? 0 };
        })
      );
    }

    case 'CLEAR_SERIES': {
      const db = await getDb();
      clearPortraitFlightCaches(db, msg.seriesId);
      await clearSeries(db, msg.seriesId);
      for (const k of chapterSynopsisSessionCache.keys()) {
        if (k.startsWith(`${msg.seriesId}::`)) chapterSynopsisSessionCache.delete(k);
      }
      return { ok: true };
    }

    case 'SEARCH_LOCAL_CHARACTERS': {
      const db = await getDb();
      const q = msg.query.trim().toLowerCase();
      const rosterRec = await getSeriesRoster(db, msg.seriesId);
      const roster = rosterRec?.roster ?? [];
      const results: LocalSearchResult[] = [];
      for (const entry of roster) {
        const lower = entry.name.toLowerCase();
        const altHit = entry.alternatives.some((a) => a.toLowerCase().includes(q));
        if (q && !lower.includes(q) && !altHit) continue;
        const cachedP = entry.imageUrl ? await getCachedPortrait(db, entry.imageUrl) : undefined;
        results.push({
          nameKey: normalizeName(entry.name),
          displayName: entry.name,
          portraitDataUrl: cachedP?.dataUrl,
          portraitSource: entry.source,
        });
        if (results.length >= 12) break;
      }
      return results;
    }

    case 'SW_CAPTURE_AND_CROP': {
      const windowId = sender.tab?.windowId ?? chrome.windows.WINDOW_ID_CURRENT;
      const cap = await captureTabCropInSw(windowId, {
        clientX: msg.clientX,
        clientY: msg.clientY,
        viewW: msg.viewW,
        viewH: msg.viewH,
        dpr: msg.dpr,
      });
      return { cleanCropDataUrl: cap.cleanCropDataUrl, hasLikelyText: cap.hasLikelyText };
    }

    case 'GET_LOCAL_OCR_STATUS': {
      const settings = await getSettings();
      if (settings.enableLocalOcr === false) {
        return { status: 'disabled' };
      }
      return ocrState;
    }

    case 'SET_SPOILER_SHIELD': {
      await setSpoilerShieldEnabled(msg.seriesId, msg.enabled);
      return { ok: true, enabled: msg.enabled };
    }

    case 'LOOKUP_NAME':
      return { status: 'error', message: 'Use port lookup.' } satisfies LookupResponse;

    default:
      return undefined;
  }
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onConnect) {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'manga-lens-lookup') return;
    const controllers = new Map<string, AbortController>();
    port.onMessage.addListener((req: PortLookupRequest) => {
      void handlePortLookup(port, req, controllers);
    });
    port.onDisconnect.addListener(() => {
      for (const ctrl of controllers.values()) ctrl.abort('disconnect');
      controllers.clear();
    });
  });
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((msg: ExtMessage, sender, sendResponse) => {
    if (msg && 'target' in msg && msg.target === 'offscreen') return false;
    handleMessage(msg, sender)
      .then(sendResponse)
      .catch((err) => sendResponse({ error: err instanceof Error ? err.message : String(err) }));
    return true;
  });
}
