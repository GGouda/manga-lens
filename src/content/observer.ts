export interface PageMediaItem {
  el: HTMLImageElement | HTMLCanvasElement;
  imgIndex: number;
  imgKey: string;
  width: number;
  height: number;
}

export interface ReaderObserverCallbacks {
  onPageChanged: (url: string, title: string, ogTitle?: string, domHeading?: string) => void;
}

export function extractDomHeading(pathname = location.pathname): string | undefined {
  const slugMatch = pathname.match(/\/(?:title|manga|comic|read)\/([^/]+)/i);
  if (slugMatch?.[1]) {
    const slug = slugMatch[1];
    const links = document.querySelectorAll<HTMLAnchorElement>('a[href*="/title/"], a[href*="/manga/"], a[href*="/comic/"]');
    for (const a of links) {
      const href = a.getAttribute('href') ?? '';
      if (!href.includes(slug)) continue;
      const text = a.textContent?.trim();
      if (text && text.length >= 2) return text;
    }
  }
  const h1 = document.querySelector<HTMLElement>('h1')?.textContent?.trim();
  if (h1 && h1.length >= 2) return h1;
  const h2 = document.querySelector<HTMLElement>('h2')?.textContent?.trim();
  return h2 && h2.length >= 2 ? h2 : undefined;
}

function isMediaCandidate(el: Element, minWidth = 150, minHeight = 120): el is HTMLImageElement | HTMLCanvasElement {
  if (!(el instanceof HTMLImageElement) && !(el instanceof HTMLCanvasElement)) return false;
  if (el instanceof HTMLImageElement && (!el.complete || el.naturalWidth === 0)) return false;
  if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) return false;
  const rect = el.getBoundingClientRect();
  return rect.width >= minWidth && rect.height >= minHeight;
}

export class ReaderObserver {
  private mediaIndexMap = new WeakMap<Element, number>();
  private nextMediaIndex = 0;
  private titleObs: MutationObserver | null = null;
  private checkTimers: ReturnType<typeof setTimeout>[] = [];
  private navCleanup: (() => void) | null = null;
  private lastUrl = '';
  private lastTitle = '';
  private currentCh = 0;
  private active = false;

  constructor(private readonly callbacks: ReaderObserverCallbacks) {}

  setCurrentChapter(ch: number): void {
    if (ch !== this.currentCh) {
      this.currentCh = ch;
      this.mediaIndexMap = new WeakMap();
      this.nextMediaIndex = 0;
    }
  }

  getMediaItem(el: Element): PageMediaItem | null {
    if (!(el instanceof HTMLImageElement) && !(el instanceof HTMLCanvasElement)) return null;
    let idx = this.mediaIndexMap.get(el);
    if (idx === undefined) {
      idx = this.nextMediaIndex++;
      this.mediaIndexMap.set(el, idx);
    }
    const width = el instanceof HTMLImageElement ? el.naturalWidth || el.clientWidth : el.width || el.clientWidth;
    const height = el instanceof HTMLImageElement ? el.naturalHeight || el.clientHeight : el.height || el.clientHeight;
    const imgKey = el instanceof HTMLImageElement ? el.currentSrc || el.src || String(idx) : String(idx);
    return { el, imgIndex: idx, imgKey, width, height };
  }

  findLoadingImageAtPoint(x: number, y: number): HTMLImageElement | null {
    const imgs = document.querySelectorAll('img');
    for (const el of imgs) {
      if (el.complete && el.naturalWidth > 0) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width >= 150 && rect.height >= 120 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        return el;
      }
    }
    return null;
  }

  findMediaAtPoint(x: number, y: number): PageMediaItem | null {
    if (typeof document.elementsFromPoint === 'function') {
      for (const el of document.elementsFromPoint(x, y)) {
        if (isMediaCandidate(el)) {
          return this.getMediaItem(el);
        }
      }
    }
    // Fallback when transparent reader overlays intercept hit-testing
    const nodes = document.querySelectorAll('img, canvas');
    let best: HTMLImageElement | HTMLCanvasElement | null = null;
    let bestArea = Number.POSITIVE_INFINITY;
    let bestCurrent = false;
    for (const el of nodes) {
      if (!isMediaCandidate(el)) continue;
      const rect = el.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        const isCurrent = Boolean(el.closest('[data-book-scroller="current"]'));
        const area = rect.width * rect.height;
        if ((isCurrent && !bestCurrent) || (isCurrent === bestCurrent && area < bestArea)) {
          bestArea = area;
          bestCurrent = isCurrent;
          best = el;
        }
      }
    }
    return best ? this.getMediaItem(best) : null;
  }

  start(): void {
    if (this.active) return;
    this.active = true;

    const titleEl = document.querySelector('title');
    if (titleEl) {
      this.titleObs = new MutationObserver(() => this.checkRouteChange());
      this.titleObs.observe(titleEl, { childList: true, characterData: true, subtree: true });
    }

    const scheduleCheck = () => {
      for (const id of this.checkTimers) clearTimeout(id);
      this.checkTimers = [
        setTimeout(() => this.checkRouteChange(), 120),
        setTimeout(() => this.checkRouteChange(), 450),
      ];
    };
    const nav = (window as unknown as { navigation?: EventTarget }).navigation;
    nav?.addEventListener?.('navigate', scheduleCheck);
    nav?.addEventListener?.('navigatesuccess', scheduleCheck);
    window.addEventListener('popstate', scheduleCheck);
    this.navCleanup = () => {
      nav?.removeEventListener?.('navigate', scheduleCheck);
      nav?.removeEventListener?.('navigatesuccess', scheduleCheck);
      window.removeEventListener('popstate', scheduleCheck);
    };

    this.checkRouteChange();
  }

  destroy(): void {
    if (!this.active) return;
    this.active = false;
    this.titleObs?.disconnect();
    this.titleObs = null;
    for (const id of this.checkTimers) clearTimeout(id);
    this.checkTimers = [];
    this.navCleanup?.();
    this.navCleanup = null;
  }

  private checkRouteChange(): void {
    const route = `${location.origin}${location.pathname}`;
    const title = document.title;
    if (route === this.lastUrl && title === this.lastTitle) return;
    this.lastUrl = route;
    this.lastTitle = title;
    const ogTitle = document.querySelector<HTMLMetaElement>('meta[property="og:title"]')?.content;
    const domHeading = extractDomHeading(location.pathname);
    this.callbacks.onPageChanged(location.href, title, ogTitle, domHeading);
  }
}
