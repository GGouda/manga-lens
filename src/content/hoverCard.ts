import type { LocalSearchResult, LookupResponse, ResolvedCharacter, ResolvedPortrait } from '../shared/types';

export interface HoverCardActions {
  onSelectOtherName: (name: string, tabGroup?: string[]) => void;
  onRetryVision?: () => void;
  onSearchLocal?: (query: string) => Promise<LocalSearchResult[]>;
  onFixSeries?: (newTitle: string) => void;
}

const CARD_STYLES = `
:host {
  all: initial;
  position: fixed;
  z-index: 2147483647;
  pointer-events: auto;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
*, *::before, *::after { box-sizing: border-box; }
.card {
  width: 360px;
  max-width: calc(100vw - 24px);
  background: #141416;
  color: #f2efe9;
  border: 1px solid #2c2c30;
  border-radius: 6px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.65);
  padding: 12px;
  font-size: 13px;
  line-height: 1.45;
}
.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
  padding-bottom: 8px;
  border-bottom: 1px solid #242428;
}
.tab {
  appearance: none;
  background: #1d1d21;
  color: #a1a09a;
  border: 1px solid #2c2c30;
  border-radius: 4px;
  padding: 3px 8px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.tab.active {
  background: #2b2419;
  color: #e0a458;
  border-color: #e0a458;
}
.tab:focus-visible, .action-btn:focus-visible, .search-row-btn:focus-visible, .search-input:focus-visible {
  outline: 2px solid #e0a458;
  outline-offset: 2px;
}
.body {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}
.portrait-frame {
  position: relative;
  flex: 0 0 96px;
  width: 96px;
  height: 120px;
  background: #1c1c20;
  border: 1px solid #2c2c30;
  border-radius: 4px;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #777670;
  font-size: 11px;
  text-align: center;
  padding: 6px;
}
.portrait-frame.has-img {
  padding: 0;
}
.portrait-frame img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.portrait-frame img.shielded {
  filter: blur(12px);
  transition: filter 0.12s ease;
}
.portrait-frame.revealed img.shielded {
  filter: none;
}
.shield-chip {
  position: absolute;
  inset: auto 4px 6px 4px;
  background: rgba(20, 20, 22, 0.9);
  color: #e0a458;
  border: 1px solid rgba(224, 164, 88, 0.55);
  border-radius: 4px;
  padding: 2px 4px;
  font-size: 10px;
  font-weight: 600;
  text-align: center;
  cursor: pointer;
  user-select: none;
}
.portrait-frame.revealed .shield-chip {
  opacity: 0;
  pointer-events: none;
}
.source-badge {
  position: absolute;
  top: 4px;
  left: 4px;
  background: rgba(20, 20, 22, 0.88);
  color: #e0a458;
  border: 1px solid rgba(224, 164, 88, 0.45);
  border-radius: 3px;
  padding: 1px 5px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.02em;
}
.info-col {
  flex: 1;
  min-width: 0;
}
.name-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 5px;
}
.name {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: #f2efe9;
  word-break: break-word;
}
.ch-badge {
  flex: 0 0 auto;
  font-size: 10.5px;
  font-weight: 600;
  color: #e0a458;
  background: #2b2419;
  border: 1px solid rgba(224, 164, 88, 0.4);
  border-radius: 3px;
  padding: 1px 5px;
  white-space: nowrap;
}
.bio {
  margin: 0;
  color: #d6d3cb;
  font-size: 12.5px;
  line-height: 1.48;
  min-height: 36px;
}
.bio.streaming {
  color: #a1a09a;
}
.card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid #242428;
}
.action-btn {
  appearance: none;
  background: #1d1d21;
  color: #a1a09a;
  border: 1px solid #2c2c30;
  border-radius: 4px;
  padding: 3px 8px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.action-btn:hover {
  color: #f2efe9;
  border-color: #44444a;
}
.action-btn.accent {
  color: #e0a458;
  border-color: rgba(224, 164, 88, 0.45);
}
.status-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.muted { color: #a1a09a; font-size: 12px; }
.search-input {
  width: 100%;
  background: #1c1c20;
  color: #f2efe9;
  border: 1px solid #2c2c30;
  border-radius: 4px;
  padding: 6px 8px;
  font-size: 12px;
}
.ask-row {
  display: flex;
  gap: 6px;
  align-items: center;
}
.ask-row .search-input {
  flex: 1;
  min-width: 0;
}
.ask-submit {
  appearance: none;
  flex: 0 0 auto;
  background: #2b2419;
  color: #e0a458;
  border: 1px solid rgba(224, 164, 88, 0.55);
  border-radius: 4px;
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.ask-submit:hover {
  background: #362d1e;
  border-color: #e0a458;
}
.ask-submit:focus-visible {
  outline: 2px solid #e0a458;
  outline-offset: 2px;
}
.chip-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.chip-label {
  font-size: 11px;
  color: #8c8b85;
}
.search-results {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 150px;
  overflow-y: auto;
}
.search-results:empty {
  display: none;
}
.search-row-btn {
  appearance: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  text-align: left;
  background: #1c1c20;
  border: 1px solid #2c2c30;
  border-radius: 4px;
  padding: 5px 8px;
  color: #f2efe9;
  font-size: 12px;
  cursor: pointer;
}
.search-row-btn:hover,
.search-row-btn.active {
  background: #2b2419;
  border-color: #e0a458;
  color: #f2efe9;
}
.loading-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  background: #141416;
  color: #f2efe9;
  border: 1px solid #2c2c30;
  border-radius: 999px;
  font-size: 12px;
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.55);
}
.spinner {
  width: 12px;
  height: 12px;
  border: 2px solid #2c2c30;
  border-top-color: #e0a458;
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .spinner { animation: none; border-top-color: #e0a458; }
}
`;

export class HoverCardController {
  private host: HTMLDivElement;
  private shadow: ShadowRoot;
  private root: HTMLDivElement;
  private pointerInside = false;
  private activeCandidateIdx = 0;
  private currentResponse: LookupResponse | null = null;
  private lastAnchor = { x: 0, y: 0 };
  private portraitEl: HTMLDivElement | null = null;
  private bioEl: HTMLDivElement | null = null;
  private tabGroup: string[] = [];
  private tabResponses = new Map<string, LookupResponse>();
  private pendingTabName: string | null = null;
  private activeInputEnter: (() => void) | null = null;
  private searchSeq = 0;
  private onFullscreenChange = () => {
    const target = (document.fullscreenElement as HTMLElement | null) ?? document.documentElement;
    if (this.host.parentElement !== target) {
      target.appendChild(this.host);
    }
  };

  constructor(private readonly actions: HoverCardActions, mountParent: HTMLElement = document.documentElement) {
    this.host = document.createElement('div');
    this.host.setAttribute('data-manga-lens-host', '1');
    this.host.style.display = 'none';

    this.shadow = this.host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CARD_STYLES;
    this.root = document.createElement('div');
    this.shadow.append(style, this.root);

    // Prevent Shadow DOM keyboard/pointer events from leaking (retargeted as <div>) to manga reader shortcuts
    for (const evt of ['keydown', 'keyup', 'keypress', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'click'] as const) {
      this.root.addEventListener(evt, (e) => {
        e.stopPropagation();
      });
    }

    this.host.addEventListener('mouseenter', () => {
      this.pointerInside = true;
    });
    this.host.addEventListener('mouseleave', () => {
      this.pointerInside = false;
      if (this.currentResponse !== null && !this.isInputFocused()) {
        this.hide();
      }
    });

    mountParent.appendChild(this.host);
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
  }

  isPointerInside(): boolean {
    return this.pointerInside;
  }

  isVisible(): boolean {
    return this.host.style.display !== 'none';
  }

  isInputFocused(): boolean {
    const active = this.shadow.activeElement;
    return active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
  }

  triggerFocusedInputEnter(): void {
    this.activeInputEnter?.();
  }

  containsEventTarget(target: EventTarget | null): boolean {
    return target instanceof Node && (target === this.host || this.host.contains(target));
  }

  getAnchor(): { x: number; y: number } {
    return this.lastAnchor;
  }

  getRect(): DOMRect | null {
    if (!this.isVisible()) return null;
    return this.host.getBoundingClientRect();
  }

  showLoading(x: number, y: number, label = 'Looking up character…'): void {
    this.lastAnchor = { x, y };
    this.currentResponse = null;
    this.activeInputEnter = null;
    this.root.replaceChildren();
    const pill = document.createElement('div');
    pill.className = 'loading-pill';
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');
    const spin = document.createElement('span');
    spin.className = 'spinner';
    const text = document.createElement('span');
    text.textContent = label;
    pill.append(spin, text);
    this.root.appendChild(pill);
    this.position(x, y);
  }

  showToast(x: number, y: number, label: string): void {
    this.lastAnchor = { x, y };
    this.currentResponse = null;
    this.activeInputEnter = null;
    this.root.replaceChildren();
    const pill = document.createElement('div');
    pill.className = 'loading-pill';
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');
    const text = document.createElement('span');
    text.textContent = label;
    pill.append(text);
    this.root.appendChild(pill);
    this.position(x, y);
  }

  updateBio(bio: string): void {
    if (this.currentResponse?.candidates?.[this.activeCandidateIdx]) {
      this.currentResponse.candidates[this.activeCandidateIdx].bio = bio;
    }
    if (this.bioEl) {
      this.bioEl.classList.remove('streaming');
      this.bioEl.textContent = bio;
      // Keep card inside viewport if streaming text grows it past the bottom edge
      const rect = this.host.getBoundingClientRect();
      const overflowY = rect.bottom - (window.innerHeight - 12);
      if (overflowY > 0) {
        const curTop = Number.parseFloat(this.host.style.top) || rect.top;
        this.host.style.top = `${Math.max(12, Math.round(curTop - overflowY))}px`;
      }
    }
  }

  updatePortrait(portrait: ResolvedPortrait): void {
    const cand = this.currentResponse?.candidates?.[this.activeCandidateIdx];
    if (cand) {
      cand.portraits = [portrait];
      delete cand.portraitBlockedReason;
    }
    if (!this.portraitEl) return;
    this.renderPortraitInto(this.portraitEl, portrait, Boolean(cand?.portraitShielded));
  }

  updateMatch(response: LookupResponse, bioPending = false): void {
    if (response.status !== 'match' || !response.candidates?.[0] || !this.currentResponse?.candidates?.[0]) {
      this.showResponse(response, this.lastAnchor.x, this.lastAnchor.y, bioPending, { preserveTabs: this.tabGroup.length > 1 });
      return;
    }
    const prev = this.currentResponse.candidates[0];
    const next = response.candidates[0];
    const prevLow = prev.canonicalName.toLowerCase();
    const nextLow = next.canonicalName.toLowerCase();
    const queryLow = response.queryName?.toLowerCase();

    // Update tab label in place so late canonical renames (e.g. "Yomo" -> "Renji Yomo") never duplicate tabs
    if (prevLow !== nextLow && !this.tabGroup.some((t) => t.toLowerCase() === nextLow)) {
      const idx = this.tabGroup.findIndex((t) => {
        const low = t.toLowerCase();
        return low === prevLow || (queryLow !== undefined && low === queryLow);
      });
      if (idx >= 0) this.tabGroup[idx] = next.canonicalName;
    }

    const mergedBio = next.bio || prev.bio;
    const mergedPortraits = next.portraits.length > 0 ? next.portraits : prev.portraits;
    const mergedCandidate: ResolvedCharacter = {
      ...prev,
      ...next,
      bio: mergedBio,
      portraits: mergedPortraits,
      portraitShielded: next.portraitShielded ?? prev.portraitShielded,
    };
    const mergedResponse: LookupResponse = {
      ...this.currentResponse,
      ...response,
      candidates: [mergedCandidate],
    };
    this.currentResponse = mergedResponse;
    this.tabResponses.set(nextLow, mergedResponse);
    if (prevLow !== nextLow) this.tabResponses.set(prevLow, mergedResponse);
    if (queryLow) this.tabResponses.set(queryLow, mergedResponse);

    const nameEl = this.root.querySelector<HTMLElement>('.name');
    if (nameEl) nameEl.textContent = mergedCandidate.canonicalName;

    const tabsEl = this.root.querySelector<HTMLElement>('.tabs');
    if (tabsEl && this.tabGroup.length > 1) {
      tabsEl.replaceWith(this.buildTabsEl(mergedCandidate.canonicalName));
    }

    if (next.portraits.length > 0 && this.portraitEl && !this.portraitEl.classList.contains('has-img')) {
      this.renderPortraitInto(
        this.portraitEl,
        next.portraits[next.portraits.length - 1],
        Boolean(mergedCandidate.portraitShielded)
      );
    }
    if (mergedBio && this.bioEl && this.bioEl.textContent !== mergedBio) {
      this.updateBio(mergedBio);
    }
  }

  resetTabGroup(): void {
    this.tabGroup = [];
    this.tabResponses.clear();
    this.pendingTabName = null;
  }

  showTabLoading(name: string): void {
    this.pendingTabName = name;
    this.portraitEl = null;
    this.bioEl = null;
    this.activeInputEnter = null;
    if (this.tabGroup.length <= 1) {
      this.showLoading(this.lastAnchor.x, this.lastAnchor.y, `Looking up ${name}…`);
      return;
    }
    this.root.replaceChildren();
    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Character info');

    card.appendChild(this.buildTabsEl(name));

    const body = document.createElement('div');
    body.className = 'body';
    const pill = document.createElement('div');
    pill.className = 'loading-pill';
    pill.style.border = 'none';
    pill.style.boxShadow = 'none';
    pill.style.padding = '4px 0';
    const spin = document.createElement('span');
    spin.className = 'spinner';
    const text = document.createElement('span');
    text.textContent = `Looking up ${name}…`;
    pill.append(spin, text);
    body.appendChild(pill);
    card.appendChild(body);
    this.root.appendChild(card);
  }

  showResponse(
    response: LookupResponse,
    x: number,
    y: number,
    bioPending = false,
    opts?: { preserveTabs?: boolean }
  ): void {
    this.lastAnchor = { x, y };
    this.currentResponse = response;
    this.activeCandidateIdx = 0;

    if (response.status === 'match' && response.candidates?.[0]) {
      const active = response.candidates[0];
      if (!opts?.preserveTabs || this.tabGroup.length === 0) {
        const seen = new Set<string>([active.canonicalName.toLowerCase()]);
        const group = [active.canonicalName];
        for (const n of response.otherNames ?? []) {
          const low = n.toLowerCase();
          if (!seen.has(low)) {
            seen.add(low);
            group.push(n);
          }
        }
        this.tabGroup = group;
        this.tabResponses.clear();
      } else {
        // Keep stable tab order; update clicked alias label to resolved canonicalName if needed
        const activeLow = active.canonicalName.toLowerCase();
        const pendingLow = this.pendingTabName?.toLowerCase();
        if (!this.tabGroup.some((t) => t.toLowerCase() === activeLow)) {
          const idx = pendingLow ? this.tabGroup.findIndex((t) => t.toLowerCase() === pendingLow) : -1;
          if (idx >= 0) this.tabGroup[idx] = active.canonicalName;
          else this.tabGroup.push(active.canonicalName);
        }
      }
      this.tabResponses.set(active.canonicalName.toLowerCase(), response);
      if (response.queryName) this.tabResponses.set(response.queryName.toLowerCase(), response);
      if (this.pendingTabName) this.tabResponses.set(this.pendingTabName.toLowerCase(), response);
      this.pendingTabName = null;
    }

    this.render(bioPending);
    if (!opts?.preserveTabs) {
      this.position(x, y);
    }
  }

  showSearchPanel(
    x: number,
    y: number,
    heading: string,
    subtitle: string,
    opts?: {
      scanVision?: boolean;
      chapterContext?: string;
      suggestedWords?: string[];
      showCastInitially?: boolean;
    }
  ): void {
    this.lastAnchor = { x, y };
    this.currentResponse = { status: 'error', message: subtitle };
    this.portraitEl = null;
    this.bioEl = null;
    this.activeInputEnter = null;
    this.root.replaceChildren();

    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', heading);

    const box = document.createElement('div');
    box.className = 'status-box';

    const headRow = document.createElement('div');
    headRow.className = 'name-row';
    headRow.style.marginBottom = '0';
    const title = document.createElement('div');
    title.className = 'name';
    title.textContent = heading;
    headRow.appendChild(title);
    if (opts?.chapterContext) {
      const chBadge = document.createElement('span');
      chBadge.className = 'ch-badge';
      chBadge.textContent = opts.chapterContext;
      headRow.appendChild(chBadge);
    }
    box.appendChild(headRow);

    if (subtitle) {
      const sub = document.createElement('div');
      sub.className = 'muted';
      sub.textContent = subtitle;
      box.appendChild(sub);
    }

    const listboxId = 'manga-lens-cast-listbox';
    const askRow = document.createElement('div');
    askRow.className = 'ask-row';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'search-input';
    input.placeholder = 'Type any character name…';
    input.setAttribute('aria-label', 'Character name to look up');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', listboxId);
    input.setAttribute('aria-expanded', 'false');

    const askBtn = document.createElement('button');
    askBtn.type = 'button';
    askBtn.className = 'ask-submit';
    askBtn.textContent = 'Ask';
    askRow.append(input, askBtn);
    box.appendChild(askRow);

    const words = (opts?.suggestedWords ?? []).filter((w) => w.trim().length > 0).slice(0, 5);
    if (words.length > 0) {
      const chipRow = document.createElement('div');
      chipRow.className = 'chip-group';
      const lbl = document.createElement('span');
      lbl.className = 'chip-label';
      lbl.textContent = 'Bubble:';
      chipRow.appendChild(lbl);
      for (const w of words) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'action-btn';
        chip.textContent = w;
        chip.addEventListener('click', () => this.actions.onSelectOtherName(w));
        chipRow.appendChild(chip);
      }
      box.appendChild(chipRow);
    }

    const resultsBox = document.createElement('div');
    resultsBox.id = listboxId;
    resultsBox.className = 'search-results';
    resultsBox.setAttribute('role', 'listbox');
    resultsBox.setAttribute('aria-label', 'Matching characters');

    let resultNames: string[] = [];
    let rowButtons: HTMLButtonElement[] = [];
    let activeIdx = -1;

    const clearActiveRow = () => {
      activeIdx = -1;
      for (const b of rowButtons) {
        b.classList.remove('active');
        b.setAttribute('aria-selected', 'false');
      }
      input.removeAttribute('aria-activedescendant');
    };

    const setActiveRow = (idx: number, scroll = false) => {
      if (rowButtons.length === 0) {
        clearActiveRow();
        return;
      }
      const bounded = ((idx % rowButtons.length) + rowButtons.length) % rowButtons.length;
      activeIdx = bounded;
      for (let i = 0; i < rowButtons.length; i++) {
        const isAct = i === bounded;
        rowButtons[i].classList.toggle('active', isAct);
        rowButtons[i].setAttribute('aria-selected', String(isAct));
      }
      input.setAttribute('aria-activedescendant', rowButtons[bounded].id);
      if (scroll) {
        rowButtons[bounded].scrollIntoView?.({ block: 'nearest' });
      }
    };

    const runSearch = async (q: string) => {
      const trimmed = q.trim();
      const seq = ++this.searchSeq;
      if (!this.actions.onSearchLocal || (!trimmed && !opts?.showCastInitially)) {
        resultNames = [];
        rowButtons = [];
        activeIdx = -1;
        resultsBox.replaceChildren();
        input.removeAttribute('aria-activedescendant');
        input.setAttribute('aria-expanded', 'false');
        return;
      }
      const limit = opts?.showCastInitially ? 6 : 4;
      const rows = (await this.actions.onSearchLocal(trimmed)).slice(0, limit);
      if (seq !== this.searchSeq || !resultsBox.isConnected) return;
      resultNames = rows.map((r) => r.displayName);
      rowButtons = [];
      activeIdx = -1;
      resultsBox.replaceChildren();
      input.removeAttribute('aria-activedescendant');
      input.setAttribute('aria-expanded', String(rows.length > 0));
      rows.forEach((r, i) => {
        const btn = document.createElement('button');
        btn.id = `${listboxId}-opt-${i}`;
        btn.type = 'button';
        btn.className = 'search-row-btn';
        btn.setAttribute('role', 'option');
        btn.setAttribute('aria-selected', 'false');
        const nameSpan = document.createElement('span');
        nameSpan.textContent = r.displayName;
        btn.append(nameSpan);
        btn.addEventListener('pointerenter', () => setActiveRow(i, false));
        btn.addEventListener('click', () => this.actions.onSelectOtherName(r.displayName));
        resultsBox.appendChild(btn);
        rowButtons.push(btn);
      });
    };

    // Enter / Ask always looks up what the user typed unless they explicitly arrow-selected a roster suggestion
    const submitSearch = () => {
      const target = activeIdx >= 0 ? resultNames[activeIdx] : input.value.trim();
      if (target) this.actions.onSelectOtherName(target);
    };
    this.activeInputEnter = submitSearch;

    askBtn.addEventListener('click', submitSearch);
    input.addEventListener('input', () => {
      clearActiveRow();
      void runSearch(input.value);
    });
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        if (rowButtons.length > 0) setActiveRow(activeIdx + 1, true);
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (rowButtons.length > 0) setActiveRow(activeIdx <= 0 ? rowButtons.length - 1 : activeIdx - 1, true);
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        submitSearch();
      }
    });
    box.appendChild(resultsBox);
    if (opts?.showCastInitially) {
      void runSearch('');
    }

    if (opts?.scanVision && this.actions.onRetryVision) {
      const actionsRow = document.createElement('div');
      actionsRow.className = 'card-actions';
      const scanBtn = document.createElement('button');
      scanBtn.type = 'button';
      scanBtn.className = 'action-btn accent';
      scanBtn.textContent = 'Scan with Vision AI';
      scanBtn.addEventListener('click', () => this.actions.onRetryVision?.());
      actionsRow.appendChild(scanBtn);
      box.appendChild(actionsRow);
    }

    card.appendChild(box);
    this.root.appendChild(card);
    this.position(x, y);
    input.focus({ preventScroll: true });
    requestAnimationFrame(() => input.focus({ preventScroll: true }));
  }

  hide(): void {
    this.searchSeq++;
    this.host.style.display = 'none';
    this.pointerInside = false;
    this.currentResponse = null;
    this.portraitEl = null;
    this.bioEl = null;
    this.activeInputEnter = null;
    this.resetTabGroup();
  }

  destroy(): void {
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    this.host.remove();
  }

  private renderPortraitInto(frame: HTMLDivElement, portrait: ResolvedPortrait, shielded: boolean): void {
    if (!portrait?.dataUrl) return;
    frame.replaceChildren();
    frame.classList.add('has-img');
    frame.classList.remove('revealed');
    const img = document.createElement('img');
    img.src = portrait.dataUrl;
    img.alt = 'Character portrait';
    if (shielded) img.classList.add('shielded');
    const badge = document.createElement('span');
    badge.className = 'source-badge';
    badge.textContent = portrait.source;
    frame.append(img, badge);

    if (shielded) {
      const chip = document.createElement('span');
      chip.className = 'shield-chip';
      chip.textContent = 'Hold to reveal';
      const reveal = () => frame.classList.add('revealed');
      const conceal = () => frame.classList.remove('revealed');
      chip.addEventListener('pointerdown', reveal);
      chip.addEventListener('pointerup', conceal);
      chip.addEventListener('pointerleave', conceal);
      frame.appendChild(chip);
    }
  }

  private buildTabsEl(activeName: string): HTMLDivElement {
    const tabs = document.createElement('div');
    tabs.className = 'tabs';
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Detected characters');
    const activeLow = activeName.toLowerCase();

    for (const tabName of this.tabGroup) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isActive = tabName.toLowerCase() === activeLow;
      btn.className = isActive ? 'tab active' : 'tab';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(isActive));
      btn.textContent = tabName;
      if (!isActive) {
        btn.addEventListener('click', () => {
          const cached = this.tabResponses.get(tabName.toLowerCase());
          if (cached && cached.candidates?.[0]?.bio) {
            this.showResponse(cached, this.lastAnchor.x, this.lastAnchor.y, false, { preserveTabs: true });
            return;
          }
          this.actions.onSelectOtherName(tabName, [...this.tabGroup]);
        });
      }
      tabs.appendChild(btn);
    }
    return tabs;
  }

  private render(bioPending = false): void {
    const res = this.currentResponse;
    this.root.replaceChildren();
    this.portraitEl = null;
    this.bioEl = null;
    this.activeInputEnter = null;
    if (!res) return;

    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Character info');

    if (res.status !== 'match' || !res.candidates?.length) {
      const box = document.createElement('div');
      box.className = 'status-box';
      const title = document.createElement('div');
      title.className = 'name';
      title.textContent =
        res.status === 'no_key'
          ? 'API key required'
          : res.status === 'rate_limited'
            ? 'Rate limit paused'
            : res.status === 'ambiguous'
              ? 'Title / role detected'
              : 'Manga Lens';
      const msg = document.createElement('div');
      msg.className = 'muted';
      msg.textContent = res.message ?? 'Unable to look up character.';
      box.append(title, msg);
      card.appendChild(box);
      this.root.appendChild(card);
      return;
    }

    const active: ResolvedCharacter = res.candidates[this.activeCandidateIdx] ?? res.candidates[0];

    if (this.tabGroup.length > 1) {
      card.appendChild(this.buildTabsEl(active.canonicalName));
    }

    const body = document.createElement('div');
    body.className = 'body';

    const portraitFrame = document.createElement('div');
    portraitFrame.className = 'portrait-frame';
    this.portraitEl = portraitFrame;

    const latestPortrait = active.portraits[active.portraits.length - 1];
    if (latestPortrait) {
      this.renderPortraitInto(portraitFrame, latestPortrait, Boolean(active.portraitShielded));
    } else if (active.portraitBlockedReason === 'spoiler_alias') {
      portraitFrame.textContent = 'Portrait hidden (alias)';
    } else {
      portraitFrame.textContent = 'No portrait';
    }

    const info = document.createElement('div');
    info.className = 'info-col';

    const nameRow = document.createElement('div');
    nameRow.className = 'name-row';
    const nameEl = document.createElement('h3');
    nameEl.className = 'name';
    nameEl.textContent = active.canonicalName;
    nameRow.appendChild(nameEl);

    if (active.chapterContext) {
      const chBadge = document.createElement('span');
      chBadge.className = 'ch-badge';
      chBadge.textContent = active.chapterContext;
      nameRow.appendChild(chBadge);
    }

    const bio = document.createElement('div');
    bio.className = 'bio';
    if (bioPending && !active.bio) {
      bio.classList.add('streaming');
      bio.textContent = 'Generating…';
    } else {
      bio.textContent = active.bio || '';
    }
    this.bioEl = bio;

    info.append(nameRow, bio);
    body.append(portraitFrame, info);
    card.appendChild(body);

    const actionsRow = document.createElement('div');
    actionsRow.className = 'card-actions';

    if (this.actions.onRetryVision) {
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'action-btn';
      retryBtn.textContent = 'Wrong? ↻';
      retryBtn.title = 'Re-read this panel with Vision AI';
      retryBtn.addEventListener('click', () => this.actions.onRetryVision?.());
      actionsRow.appendChild(retryBtn);
    }

    if (this.actions.onFixSeries) {
      const fixBtn = document.createElement('button');
      fixBtn.type = 'button';
      fixBtn.className = 'action-btn';
      fixBtn.textContent = 'Wrong series?';
      fixBtn.addEventListener('click', () => {
        if (card.querySelector('.fix-series-row')) return;
        const row = document.createElement('div');
        row.className = 'card-actions fix-series-row';
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'search-input';
        inp.placeholder = 'Enter exact manga title…';
        inp.setAttribute('aria-label', 'Exact manga title');
        const applyBtn = document.createElement('button');
        applyBtn.type = 'button';
        applyBtn.className = 'action-btn accent';
        applyBtn.textContent = 'Save';
        const submit = () => {
          const val = inp.value.trim();
          if (val) this.actions.onFixSeries?.(val);
        };
        this.activeInputEnter = submit;
        applyBtn.addEventListener('click', submit);
        inp.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            submit();
          }
        });
        row.append(inp, applyBtn);
        card.appendChild(row);
        inp.focus({ preventScroll: true });
      });
      actionsRow.appendChild(fixBtn);
    }

    if (actionsRow.childElementCount > 0) {
      card.appendChild(actionsRow);
    }

    this.root.appendChild(card);
  }

  private position(clientX: number, clientY: number): void {
    this.host.style.display = 'block';
    this.host.style.visibility = 'hidden';
    this.host.style.left = '0px';
    this.host.style.top = '0px';

    const rect = this.host.getBoundingClientRect();
    const pad = 12;
    const offset = 16;

    let left = clientX + offset;
    let top = clientY + offset;

    if (left + rect.width > window.innerWidth - pad) {
      left = Math.max(pad, clientX - rect.width - offset);
    }
    if (top + rect.height > window.innerHeight - pad) {
      top = Math.max(pad, clientY - rect.height - offset);
    }

    this.host.style.left = `${Math.round(left)}px`;
    this.host.style.top = `${Math.round(top)}px`;
    this.host.style.visibility = 'visible';
  }
}
