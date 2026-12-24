import { normalizeSeriesKey } from '../shared/spot';
import type {
  ExtMessage,
  HotkeyOption,
  LocalSearchResult,
  LookupResponse,
  PortLookupEvent,
  PortLookupRequest,
  Settings,
  Spot,
} from '../shared/types';
import { HoverCardController } from './hoverCard';
import { extractDomHeading, ReaderObserver } from './observer';
import { SpatialLookupCache } from './spatialCache';
import { checkCanvasTextPresence } from './textPrefilter';

let contextDead = false;
let activeCard: HoverCardController | null = null;
let activeDismiss: (() => void) | null = null;

// Register at document_start before page scripts so site capture/bubble keyboard shortcuts never hijack our Shadow DOM inputs
for (const evt of ['keydown', 'keyup', 'keypress'] as const) {
  window.addEventListener(
    evt,
    (e) => {
      if (contextDead || !activeCard?.isVisible()) return;
      if (evt === 'keydown' && e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        activeDismiss?.();
        return;
      }
      if (!activeCard.isInputFocused()) return;
      if (evt === 'keydown' && e.key === 'Enter') {
        e.preventDefault();
        e.stopImmediatePropagation();
        activeCard.triggerFocusedInputEnter();
        return;
      }
      e.stopImmediatePropagation();
    },
    { capture: true }
  );
}

async function sendMsg<T = unknown>(msg: ExtMessage): Promise<T> {
  if (contextDead || !chrome.runtime?.id) {
    contextDead = true;
    activeCard?.hide();
    return undefined as T;
  }
  try {
    return (await chrome.runtime.sendMessage(msg)) as T;
  } catch (err) {
    if (err instanceof Error && /context invalidated/i.test(err.message)) {
      contextDead = true;
      activeCard?.hide();
      return undefined as T;
    }
    throw err;
  }
}

function isHotkeyHeld(e: MouseEvent | KeyboardEvent, hotkey: HotkeyOption): boolean {
  if (hotkey === 'Shift') return e.shiftKey;
  if (hotkey === 'Alt') return e.altKey;
  return e.ctrlKey;
}

function isEditableElement(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

const PATCH_SIZE = 384;

function encodeCanvasPatch(canvas: HTMLCanvasElement, quality: number): string {
  const webp = canvas.toDataURL('image/webp', quality);
  if (webp.startsWith('data:image/webp')) return webp;
  return canvas.toDataURL('image/jpeg', quality);
}

interface CropResult {
  cleanCropDataUrl?: string;
  reticleCropDataUrl?: string;
  captureViewport?: {
    clientX: number;
    clientY: number;
    viewW: number;
    viewH: number;
    dpr: number;
  };
  hasLikelyText: boolean;
}

type HostCropStrategy = 'drawImage' | 'capture';
const hostStrategyMem = new Map<string, HostCropStrategy>();

async function cropCursorPatch(
  el: HTMLImageElement | HTMLCanvasElement,
  clientX: number,
  clientY: number,
  beforeTabCapture?: () => Promise<void>
): Promise<CropResult> {
  const rect = el.getBoundingClientRect();
  const patchSize = PATCH_SIZE;
  const host = location.hostname.toLowerCase().replace(/^www\./, '');
  const nearSeam =
    el instanceof HTMLImageElement &&
    rect.height >= 400 &&
    (clientY - rect.top < 192 || rect.bottom - clientY < 192);
  const memo = hostStrategyMem.get(host);

  // Tier 1: Direct canvas drawImage (0ms, works on MangaDex blob: & same-origin readers)
  if (!nearSeam && memo !== 'capture') {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = patchSize;
      canvas.height = patchSize;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, patchSize, patchSize);

      const natW = el instanceof HTMLImageElement ? el.naturalWidth || rect.width : el.width || rect.width;
      const natH = el instanceof HTMLImageElement ? el.naturalHeight || rect.height : el.height || rect.height;
      const style = window.getComputedStyle(el);
      let box = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      const isContained =
        style.objectFit === 'contain' ||
        (style.objectFit === 'scale-down' && (natW > rect.width || natH > rect.height));
      if (isContained && natW > 0 && natH > 0 && rect.width > 0 && rect.height > 0) {
        const natAspect = natW / natH;
        const boxAspect = rect.width / rect.height;
        if (natAspect > boxAspect) {
          const h = rect.width / natAspect;
          box = { left: rect.left, top: rect.top + (rect.height - h) / 2, width: rect.width, height: h };
        } else {
          const w = rect.height * natAspect;
          box = { left: rect.left + (rect.width - w) / 2, top: rect.top, width: w, height: rect.height };
        }
      }
      const scaleX = natW / Math.max(1, box.width);
      const scaleY = natH / Math.max(1, box.height);
      const cx = (clientX - box.left) * scaleX;
      const cy = (clientY - box.top) * scaleY;
      const srcW = Math.max(64, Math.round(patchSize * scaleX));
      const srcH = Math.max(64, Math.round(patchSize * scaleY));
      const sx = cx - srcW / 2;
      const sy = cy - srcH / 2;
      const clipX0 = Math.max(0, sx);
      const clipY0 = Math.max(0, sy);
      const clipX1 = Math.min(natW, sx + srcW);
      const clipY1 = Math.min(natH, sy + srcH);
      if (clipX1 > clipX0 && clipY1 > clipY0) {
        const dx = ((clipX0 - sx) / srcW) * patchSize;
        const dy = ((clipY0 - sy) / srcH) * patchSize;
        const dw = ((clipX1 - clipX0) / srcW) * patchSize;
        const dh = ((clipY1 - clipY0) / srcH) * patchSize;
        ctx.drawImage(el, clipX0, clipY0, clipX1 - clipX0, clipY1 - clipY0, dx, dy, dw, dh);
      }

      const hasLikelyText = checkCanvasTextPresence(canvas).hasLikelyText;
      const cleanCropDataUrl = encodeCanvasPatch(canvas, 0.85);
      hostStrategyMem.set(host, 'drawImage');
      return { cleanCropDataUrl, hasLikelyText };
    } catch {
      // Cross-origin tainted (SecurityError); delegate capture directly to SW on the Port (0 extra IPC bounce!)
      if (!nearSeam) hostStrategyMem.set(host, 'capture');
    }
  }

  // Tier 2: Delegate captureVisibleTab + crop directly to SW inside START_CROP_LOOKUP (eliminates 2 IPC hops!)
  if (beforeTabCapture) await beforeTabCapture();
  const dpr = window.devicePixelRatio || 1;
  const isStandards = document.compatMode === 'CSS1Compat';
  const docW = isStandards ? document.documentElement.clientWidth : 0;
  const docH = isStandards ? document.documentElement.clientHeight : 0;
  const viewW = docW > 0 && docW <= window.innerWidth ? docW : window.innerWidth;
  const viewH = docH > 0 && docH <= window.innerHeight ? docH : window.innerHeight;
  return {
    captureViewport: { clientX, clientY, viewW, viewH, dpr },
    hasLikelyText: true,
  };
}

let started = false;

function startReader(initialSettings: Settings): void {
  if (started) return;
  started = true;

  let settings = initialSettings;
  let currentSeriesId = '';
  let currentSeriesTitle = '';
  let currentCh = 0;
  let lastRegisteredUrl = '';
  let lastHoveredSpot: Spot = { ch: 0, img: 0 };
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  let timerAnchor = { x: 0, y: 0 };
  let lastMouse = { x: 0, y: 0 };
  let hasMouse = false;
  let lastTriggerPos = { x: -9999, y: -9999 };
  let lastTriggerScrollY = 0;
  let anchorMediaEl: HTMLElement | null = null;
  let anchorMediaTop = 0;
  let wheelSuppressUntil = 0;
  let lastHoldTriggerAt = 0;
  let lookupSeq = 0;
  let lookupInFlight = false;
  let croppingInFlight = false;
  let activeReqId: string | null = null;
  let lastTriggerSpatial: { imgKey: string; normU: number; normV: number; width: number; height: number } | null = null;
  let activePortResponse: LookupResponse | null = null;
  let isTabSwitchLookup = false;
  let lookupPort: chrome.runtime.Port | null = null;
  const spatialCache = new SpatialLookupCache(12, 64);

  const ensurePort = (): chrome.runtime.Port | null => {
    if (contextDead || !chrome.runtime?.id) return null;
    if (lookupPort) return lookupPort;
    try {
      const p = chrome.runtime.connect({ name: 'manga-lens-lookup' });
      p.onDisconnect.addListener(() => {
        if (lookupPort === p) lookupPort = null;
      });
      p.onMessage.addListener((ev: PortLookupEvent) => {
        if (ev.reqId !== activeReqId || contextDead) return;
        const anchor = card.getAnchor();
        if (ev.type === 'STAGE_MATCH') {
          if (activePortResponse?.status === 'match' && ev.response.status === 'match') {
            card.updateMatch(ev.response, Boolean(ev.bioPending));
            const prevBio = activePortResponse?.candidates?.[0]?.bio ?? '';
            const prevPortraits = activePortResponse?.candidates?.[0]?.portraits ?? [];
            const nextCand = ev.response.candidates?.[0];
            activePortResponse = nextCand
              ? {
                  ...activePortResponse,
                  ...ev.response,
                  candidates: [
                    {
                      ...nextCand,
                      bio: nextCand.bio || prevBio,
                      portraits: nextCand.portraits.length > 0 ? nextCand.portraits : prevPortraits,
                    },
                  ],
                }
              : ev.response;
          } else {
            activePortResponse = ev.response;
            card.showResponse(ev.response, anchor.x, anchor.y, Boolean(ev.bioPending), {
              preserveTabs: isTabSwitchLookup,
            });
          }
          if (!isTabSwitchLookup && !ev.bioPending && activePortResponse.status === 'match' && lastTriggerSpatial) {
            spatialCache.set(
              currentSeriesId,
              currentCh,
              lastTriggerSpatial.imgKey,
              lastTriggerSpatial.normU,
              lastTriggerSpatial.normV,
              activePortResponse,
              8,
              lastTriggerSpatial.width,
              lastTriggerSpatial.height
            );
          }
        } else if (ev.type === 'STAGE_BIO_DELTA') {
          if (activePortResponse?.candidates?.[0]) {
            activePortResponse.candidates[0].bio = ev.fullBio;
          }
          card.updateBio(ev.fullBio);
        } else if (ev.type === 'STAGE_BIO') {
          if (activePortResponse?.candidates?.[0]) {
            activePortResponse.candidates[0].bio = ev.bio;
          }
          card.updateBio(ev.bio);
          if (!isTabSwitchLookup && activePortResponse?.status === 'match' && lastTriggerSpatial) {
            spatialCache.set(
              currentSeriesId,
              currentCh,
              lastTriggerSpatial.imgKey,
              lastTriggerSpatial.normU,
              lastTriggerSpatial.normV,
              activePortResponse,
              8,
              lastTriggerSpatial.width,
              lastTriggerSpatial.height
            );
          }
        } else if (ev.type === 'STAGE_PORTRAIT') {
          if (activePortResponse?.candidates?.[0]) {
            activePortResponse.candidates[0].portraits = [ev.portrait];
            delete activePortResponse.candidates[0].portraitBlockedReason;
          }
          card.updatePortrait(ev.portrait);
        } else if (ev.type === 'STAGE_NO_NAME') {
          card.showSearchPanel(anchor.x, anchor.y, 'Ask about a character', ev.message, {
            scanVision: Boolean(ev.canRetryVision),
            chapterContext: currentCh > 0 ? `Ch. 1–${currentCh}` : undefined,
            suggestedWords: ev.suggestedWords,
            showCastInitially: false,
          });
        } else if (ev.type === 'STAGE_ERROR') {
          card.showResponse(ev.response, anchor.x, anchor.y, false);
        } else if (ev.type === 'STAGE_DONE') {
          lookupInFlight = false;
        }
      });
      lookupPort = p;
      return p;
    } catch {
      return null;
    }
  };

  const hasOtherModifier = (e: KeyboardEvent | MouseEvent, hotkey: HotkeyOption): boolean => {
    if (hotkey === 'Shift') return e.ctrlKey || e.altKey || e.metaKey;
    if (hotkey === 'Alt') return e.ctrlKey || e.shiftKey || e.metaKey;
    return e.altKey || e.shiftKey || e.metaKey;
  };

  const cancelActiveLookup = () => {
    lookupSeq++;
    lookupInFlight = false;
    croppingInFlight = false;
    if (activeReqId && lookupPort) {
      try {
        lookupPort.postMessage({ type: 'CANCEL_LOOKUP', reqId: activeReqId } satisfies PortLookupRequest);
      } catch {
        // ignore
      }
    }
    activeReqId = null;
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
  };

  const routeKey = (rawUrl: string): string => {
    try {
      const u = new URL(rawUrl);
      return `${u.origin}${u.pathname}`;
    } catch {
      return rawUrl.split('#')[0];
    }
  };

  const registerPage = async (url: string, title: string, ogTitle?: string, domHeading?: string) => {
    const res = await sendMsg<{
      detected: { seriesId: string; seriesTitle: string; ch: number } | null;
    }>({
      type: 'REGISTER_READER_PAGE',
      url,
      title,
      ogTitle,
      domHeading,
    }).catch(() => null);

    if (!res?.detected) return false;
    const nextRoute = routeKey(url);
    if ((currentSeriesId && currentSeriesId !== res.detected.seriesId) || (lastRegisteredUrl && lastRegisteredUrl !== nextRoute)) {
      spatialCache.clear();
      cancelActiveLookup();
      card.hide();
    }
    currentSeriesId = res.detected.seriesId;
    currentSeriesTitle = res.detected.seriesTitle;
    currentCh = res.detected.ch;
    lastRegisteredUrl = nextRoute;
    observer.setCurrentChapter(currentCh);
    return true;
  };

  const ensureSeriesInfo = async () => {
    if (currentSeriesId && lastRegisteredUrl === routeKey(location.href)) return;
    const ogTitle = document.querySelector<HTMLMetaElement>('meta[property="og:title"]')?.content;
    const domHeading = extractDomHeading(location.pathname);
    const ok = await registerPage(location.href, document.title, ogTitle, domHeading);
    if (!ok && document.title.trim()) {
      const cleaned = document.title
        .replace(/\s*[-–—|:]\s*(comix(?:\.to)?|mangadex|atsu(?:\.moe)?|atsumaru|read\s+.*online).*$/i, '')
        .replace(/\b(?:chapter|ch\.?)\s*\d+(?:\.\d+)?.*$/i, '')
        .replace(/^read\s+(?=\S)/i, '')
        .trim();
      currentSeriesTitle = cleaned || document.title.trim();
      currentSeriesId = normalizeSeriesKey(currentSeriesTitle);
      currentCh = 0;
      lastRegisteredUrl = routeKey(location.href);
    }
  };

  const card = new HoverCardController({
    onSelectOtherName: async (name, tabGroup) => {
      cancelActiveLookup();
      const reqId = `req-${++lookupSeq}`;
      activeReqId = reqId;
      isTabSwitchLookup = Boolean(tabGroup && tabGroup.length > 1);
      if (isTabSwitchLookup) {
        card.showTabLoading(name);
      } else {
        card.resetTabGroup();
        const anchor = card.getAnchor();
        card.showLoading(anchor.x, anchor.y, `Looking up ${name}…`);
      }
      const spot: Spot = { ...lastHoveredSpot, ch: currentCh };
      const port = ensurePort();
      if (port) {
        port.postMessage({
          type: 'START_NAME_LOOKUP',
          reqId,
          seriesId: currentSeriesId,
          seriesTitle: currentSeriesTitle,
          name,
          otherNames: tabGroup,
          spot,
        } satisfies PortLookupRequest);
      }
    },
    onRetryVision: () => {
      spatialCache.clear();
      const anchor = card.getAnchor();
      void triggerLookup(anchor.x, anchor.y, false, true);
    },
    onSearchLocal: async (query) => {
      if (!currentSeriesId) return [];
      return (
        (await sendMsg<LocalSearchResult[]>({
          type: 'SEARCH_LOCAL_CHARACTERS',
          seriesId: currentSeriesId,
          query,
        }).catch(() => [])) ?? []
      );
    },
    onFixSeries: async (newTitle) => {
      spatialCache.clear();
      const res = await sendMsg<{ detected: { seriesId: string; seriesTitle: string; ch: number } | null }>({
        type: 'REGISTER_READER_PAGE',
        url: location.href,
        title: document.title,
        seriesOverride: newTitle,
        chOverride: currentCh,
      }).catch(() => null);
      if (res?.detected) {
        currentSeriesId = res.detected.seriesId;
        currentSeriesTitle = res.detected.seriesTitle;
        currentCh = res.detected.ch;
        lastRegisteredUrl = routeKey(location.href);
        observer.setCurrentChapter(currentCh);
        card.hide();
      }
    },
  });
  activeCard = card;
  activeDismiss = () => {
    cancelActiveLookup();
    card.hide();
  };

  const observer = new ReaderObserver({
    onPageChanged: (url, title, ogTitle, domHeading) => {
      void registerPage(url, title, ogTitle, domHeading);
    },
  });
  observer.start();

  const triggerLookup = async (x: number, y: number, isHoldMove = false, forceVision = false) => {
    if (contextDead) return;
    if (Date.now() < wheelSuppressUntil) return;
    const media = observer.findMediaAtPoint(x, y);
    if (!media) {
      if (!isHoldMove) {
        const loadingImg = observer.findLoadingImageAtPoint(x, y);
        if (loadingImg) {
          const toastSeq = ++lookupSeq;
          card.showToast(x, y, 'Page image still loading…');
          loadingImg.addEventListener(
            'load',
            () => {
              if (!contextDead && toastSeq === lookupSeq && card.isVisible()) {
                void triggerLookup(x, y, false, forceVision);
              }
            },
            { once: true }
          );
        }
      }
      return;
    }

    const seq = ++lookupSeq;
    const reqId = `req-${seq}`;
    activeReqId = reqId;
    lastTriggerPos = { x, y };
    lastTriggerScrollY = window.scrollY;
    const rect = media.el.getBoundingClientRect();
    anchorMediaEl = media.el;
    anchorMediaTop = rect.top;
    const normU = (x - rect.left) / Math.max(1, rect.width);
    const normV = (y - rect.top) / Math.max(1, rect.height);
    lastTriggerSpatial = { imgKey: media.imgKey, normU, normV, width: rect.width, height: rect.height };
    activePortResponse = null;
    isTabSwitchLookup = false;
    card.resetTabGroup();

    if (!forceVision && currentSeriesId && lastRegisteredUrl === routeKey(location.href)) {
      const cached = spatialCache.find(currentSeriesId, currentCh, media.imgKey, normU, normV, 12, rect.width, rect.height);
      if (cached) {
        lastHoveredSpot = { ch: currentCh, img: media.imgIndex };
        card.showResponse(cached, x, y, false);
        return;
      }
    }

    if (isHoldMove && Date.now() - lastHoldTriggerAt < 900) {
      return;
    }

    lookupInFlight = true;
    croppingInFlight = true;
    if (isHoldMove) lastHoldTriggerAt = Date.now();

    // Sleek floating circle spinner pill (user's preferred loading UI)
    card.showLoading(x, y, forceVision ? 'Scanning with AI…' : 'Looking up character…');

    try {
      if (!currentSeriesId || lastRegisteredUrl !== routeKey(location.href)) {
        await ensureSeriesInfo();
      }
      if (seq !== lookupSeq || contextDead || !currentSeriesId) return;

      const spot: Spot = { ch: currentCh, img: media.imgIndex };
      lastHoveredSpot = spot;

      const crop = await cropCursorPatch(media.el, x, y, async () => {
        const cRect = card.getRect();
        if (cRect) {
          const overlaps =
            cRect.left < x + 192 && cRect.right > x - 192 && cRect.top < y + 192 && cRect.bottom > y - 192;
          if (overlaps) {
            card.hide();
            await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
          }
        }
      });
      croppingInFlight = false;
      if (seq !== lookupSeq || contextDead) return;

      if (!forceVision && !crop.hasLikelyText) {
        lookupInFlight = false;
        card.showSearchPanel(x, y, 'Ask about a character', 'No text detected here. Type any name or scan with Vision.', {
          scanVision: true,
          chapterContext: currentCh > 0 ? `Ch. 1–${currentCh}` : undefined,
          showCastInitially: false,
        });
        return;
      }

      if (!card.isVisible()) card.showLoading(x, y, forceVision ? 'Scanning with AI…' : 'Looking up character…');

      const port = ensurePort();
      if (port) {
        port.postMessage({
          type: 'START_CROP_LOOKUP',
          reqId,
          seriesId: currentSeriesId,
          seriesTitle: currentSeriesTitle,
          spot,
          imgKey: media.imgKey,
          cleanCropDataUrl: crop.cleanCropDataUrl,
          reticleCropDataUrl: crop.reticleCropDataUrl,
          captureViewport: crop.captureViewport,
          forceVision,
        } satisfies PortLookupRequest);
        return;
      }
      lookupInFlight = false;
    } catch (err) {
      lookupInFlight = false;
      if (seq !== lookupSeq || contextDead) return;
      card.showResponse(
        { status: 'error', message: err instanceof Error ? err.message : 'Unable to capture region.' },
        x,
        y,
        false
      );
    } finally {
      if (seq === lookupSeq) croppingInFlight = false;
    }
  };

  const recordPointer = (x: number, y: number) => {
    lastMouse = { x, y };
    hasMouse = true;
  };

  const trackMouse = (e: MouseEvent) => {
    if (contextDead) return;
    recordPointer(e.clientX, e.clientY);
    if (card.isPointerInside()) return;

    if (!isHotkeyHeld(e, settings.hotkey) || hasOtherModifier(e, settings.hotkey)) {
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      return;
    }

    if (hoverTimer && Math.hypot(e.clientX - timerAnchor.x, e.clientY - timerAnchor.y) <= 6) {
      return;
    }
    if ((card.isVisible() || lookupInFlight) && Math.hypot(e.clientX - lastTriggerPos.x, e.clientY - lastTriggerPos.y) <= 16) {
      return;
    }

    if (hoverTimer) clearTimeout(hoverTimer);
    timerAnchor = { x: e.clientX, y: e.clientY };
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      void triggerLookup(lastMouse.x, lastMouse.y, true);
    }, 140);
  };

  window.addEventListener('pointermove', trackMouse, { capture: true, passive: true });
  window.addEventListener(
    'wheel',
    (e) => {
      if (contextDead) return;
      recordPointer(e.clientX, e.clientY);
      if (isHotkeyHeld(e, settings.hotkey)) {
        wheelSuppressUntil = Date.now() + 350;
        if (hoverTimer) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
      }
    },
    { capture: true, passive: true }
  );
  window.addEventListener(
    'mouseover',
    (e) => {
      if (!contextDead && !hasMouse) recordPointer(e.clientX, e.clientY);
    },
    { capture: true, passive: true }
  );

  window.addEventListener(
    'keydown',
    (e) => {
      if (contextDead) return;
      if (e.key === 'Escape' && card.isVisible()) {
        cancelActiveLookup();
        card.hide();
        return;
      }
      if (card.isInputFocused()) return;

      if ((e.key === 'K' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) || (e.key === '/' && card.isVisible())) {
        if (!isEditableElement(document.activeElement)) {
          e.preventDefault();
          void (async () => {
            await ensureSeriesInfo();
            const pos = hasMouse ? lastMouse : { x: window.innerWidth / 2 - 170, y: 80 };
            card.showSearchPanel(pos.x, pos.y, 'Quick Lookup', 'Type any character name (roster or not).', {
              chapterContext: currentCh > 0 ? `Ch. 1–${currentCh}` : undefined,
              showCastInitially: true,
            });
          })();
        }
        return;
      }

      if (e.repeat) return;
      const matchesKey =
        (settings.hotkey === 'Shift' && e.key === 'Shift') ||
        (settings.hotkey === 'Alt' && e.key === 'Alt') ||
        (settings.hotkey === 'Control' && e.key === 'Control');
      if (!matchesKey) return;
      if (hasOtherModifier(e, settings.hotkey)) return;
      if (isEditableElement(document.activeElement)) return;
      if (!hasMouse || card.isPointerInside()) return;

      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      void triggerLookup(lastMouse.x, lastMouse.y, false);
    },
    { capture: true }
  );

  window.addEventListener(
    'keyup',
    (e) => {
      const matchesKey =
        (settings.hotkey === 'Shift' && e.key === 'Shift') ||
        (settings.hotkey === 'Alt' && e.key === 'Alt') ||
        (settings.hotkey === 'Control' && e.key === 'Control');
      if (matchesKey && hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
    },
    { capture: true }
  );

  window.addEventListener('blur', () => {
    cancelActiveLookup();
    card.hide();
  });

  window.addEventListener('hashchange', () => {
    if (card.isVisible() || lookupInFlight) {
      cancelActiveLookup();
      card.hide();
    }
  });

  document.addEventListener(
    'scroll',
    () => {
      if (!card.isVisible() || card.isPointerInside() || card.isInputFocused() || croppingInFlight) return;
      const winDelta = Math.abs(window.scrollY - lastTriggerScrollY);
      const mediaDelta =
        anchorMediaEl && anchorMediaEl.isConnected
          ? Math.abs(anchorMediaEl.getBoundingClientRect().top - anchorMediaTop)
          : 0;
      if (winDelta > 80 || mediaDelta > 80) {
        cancelActiveLookup();
        card.hide();
      }
    },
    { capture: true, passive: true }
  );

  window.addEventListener(
    'resize',
    () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        spatialCache.clear();
        if (card.isVisible() && !card.isPointerInside()) {
          cancelActiveLookup();
          card.hide();
        }
      }, 150);
    },
    { passive: true }
  );

  document.addEventListener(
    'mousedown',
    (e) => {
      if (card.isVisible() && !card.containsEventTarget(e.target)) {
        cancelActiveLookup();
        card.hide();
      }
    },
    { capture: true }
  );

  chrome.runtime.onMessage.addListener((msg: Record<string, unknown>) => {
    if (msg.type === 'SETTINGS_UPDATED' && msg.settings) {
      settings = msg.settings as Settings;
    } else if (msg.type === 'FORCE_OVERRIDE' && typeof msg.seriesTitle === 'string' && typeof msg.ch === 'number') {
      spatialCache.clear();
      currentSeriesTitle = msg.seriesTitle;
      currentSeriesId =
        typeof msg.seriesId === 'string' && msg.seriesId ? msg.seriesId : normalizeSeriesKey(msg.seriesTitle);
      currentCh = msg.ch;
      lastRegisteredUrl = routeKey(location.href);
      observer.setCurrentChapter(currentCh);
    }
  });
}

async function waitForDomReady(): Promise<void> {
  if (document.readyState !== 'loading') return;
  await new Promise<void>((resolve) => {
    document.addEventListener('DOMContentLoaded', () => resolve(), { once: true });
  });
}

async function bootstrap(): Promise<void> {
  const g = window as unknown as { __MANGA_LENS_LOADED__?: boolean };
  if (g.__MANGA_LENS_LOADED__) return;
  g.__MANGA_LENS_LOADED__ = true;

  const host = location.hostname;
  if (!host) return;
  const check = await sendMsg<{ enabled: boolean; settings: Settings }>({
    type: 'CHECK_HOST_ENABLED',
    host,
  }).catch(() => null);
  if (!check) return;

  if (check.enabled) {
    await waitForDomReady();
    startReader(check.settings);
  } else {
    chrome.runtime.onMessage.addListener((msg: Record<string, unknown>) => {
      if (msg.type === 'HOST_ENABLED') {
        void sendMsg<{ enabled: boolean; settings: Settings }>({ type: 'CHECK_HOST_ENABLED', host }).then(async (next) => {
          if (next?.enabled) {
            await waitForDomReady();
            startReader(next.settings);
          }
        });
      }
    });
  }
}

void bootstrap();
