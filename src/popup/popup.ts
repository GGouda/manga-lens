import {
  DEFAULT_PROVIDER_PROFILES,
  normalizeSettingsProviders,
  PROVIDER_PRESETS,
  resolveProviderChain,
  validateApiBase,
  type ExtMessage,
  type HotkeyOption,
  type ProviderPreset,
  type ProviderProfile,
  type ReaderTabState,
  type SeriesRecord,
  type Settings,
  type TelemetrySummary,
} from '../shared/types';

async function sendMsg<T = unknown>(msg: ExtMessage): Promise<T> {
  const res = (await chrome.runtime.sendMessage(msg)) as T & { error?: string };
  if (res && typeof res === 'object' && 'error' in res && typeof res.error === 'string') {
    throw new Error(res.error);
  }
  return res;
}

const statusPill = document.getElementById('status-pill') as HTMLSpanElement;
const seriesTitleEl = document.getElementById('series-title') as HTMLDivElement;
const seriesMetaEl = document.getElementById('series-meta') as HTMLDivElement;
const telemetryLineEl = document.getElementById('telemetry-line') as HTMLDivElement;
const toggleOverrideBtn = document.getElementById('toggle-override') as HTMLButtonElement;
const overrideForm = document.getElementById('override-form') as HTMLFormElement;
const overrideSeriesInput = document.getElementById('override-series') as HTMLInputElement;
const overrideChInput = document.getElementById('override-ch') as HTMLInputElement;
const enableHostBtn = document.getElementById('enable-host-btn') as HTMLButtonElement;
const shieldRow = document.getElementById('shield-row') as HTMLLabelElement;
const spoilerShieldChk = document.getElementById('spoiler-shield-chk') as HTMLInputElement;

const providerTabBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.provider-tab'));
const primaryProviderSelect = document.getElementById('primary-provider') as HTMLSelectElement;
const fallbackProviderSelect = document.getElementById('fallback-provider') as HTMLSelectElement;
const getKeyLink = document.getElementById('get-key-link') as HTMLAnchorElement;
const apiBaseField = document.getElementById('api-base-field') as HTMLLabelElement;
const apiBaseInput = document.getElementById('api-base') as HTMLInputElement;
const apiKeyLabel = document.getElementById('api-key-label') as HTMLSpanElement;
const apiKeyInput = document.getElementById('api-key') as HTMLInputElement;
const toggleKeyBtn = document.getElementById('toggle-key') as HTMLButtonElement;
const synopsisModelLabel = document.getElementById('synopsis-model-label') as HTMLSpanElement;
const synopsisModelInput = document.getElementById('synopsis-model') as HTMLInputElement;
const visionModelInput = document.getElementById('vision-model') as HTMLInputElement;
const hotkeySelect = document.getElementById('hotkey') as HTMLSelectElement;
const localOcrChk = document.getElementById('local-ocr-chk') as HTMLInputElement;
const localOcrLabel = document.getElementById('local-ocr-label') as HTMLSpanElement;
const testKeyBtn = document.getElementById('test-key-btn') as HTMLButtonElement;
const saveSettingsBtn = document.getElementById('save-settings-btn') as HTMLButtonElement;
const settingsStatus = document.getElementById('settings-status') as HTMLSpanElement;
const libraryList = document.getElementById('library-list') as HTMLUListElement;

let currentTabState: ReaderTabState | null = null;
let editingProvider: ProviderPreset = 'openrouter';
let draftProviders: Record<ProviderPreset, ProviderProfile> = {
  openrouter: { ...DEFAULT_PROVIDER_PROFILES.openrouter },
  opencode_zen: { ...DEFAULT_PROVIDER_PROFILES.opencode_zen },
  custom: { ...DEFAULT_PROVIDER_PROFILES.custom },
};

function setSettingsStatus(text: string, tone: 'neutral' | 'ok' | 'error' = 'neutral'): void {
  settingsStatus.textContent = text;
  settingsStatus.classList.toggle('status-ok', tone === 'ok');
  settingsStatus.classList.toggle('status-error', tone === 'error');
}

function captureCurrentTabDraft(): void {
  const slot = draftProviders[editingProvider];
  slot.apiKey = apiKeyInput.value.trim();
  slot.synopsisModel = synopsisModelInput.value.trim();
  slot.visionModel = visionModelInput.value.trim();
  if (editingProvider === 'custom') {
    slot.apiBase = apiBaseInput.value.trim();
  }
}

function updateTabIndicators(): void {
  for (const btn of providerTabBtns) {
    const p = btn.dataset.provider as ProviderPreset;
    const isAct = p === editingProvider;
    const hasKey = Boolean(draftProviders[p]?.apiKey?.trim());
    btn.classList.toggle('active', isAct);
    btn.classList.toggle('has-key', hasKey);
    btn.setAttribute('aria-selected', String(isAct));
    btn.title = hasKey ? `${PROVIDER_PRESETS[p].label} (key saved)` : `${PROVIDER_PRESETS[p].label} (no key)`;
  }
}

function applyProviderUi(preset: ProviderPreset): void {
  editingProvider = preset;
  const meta = PROVIDER_PRESETS[preset];
  const slot = draftProviders[preset];

  apiKeyLabel.textContent = meta.keyLabel;
  apiKeyInput.placeholder = meta.keyPlaceholder;
  apiKeyInput.value = slot.apiKey;
  synopsisModelLabel.textContent = meta.synopsisLabel;
  synopsisModelInput.placeholder = meta.modelPlaceholder;
  synopsisModelInput.value = slot.synopsisModel || DEFAULT_PROVIDER_PROFILES[preset].synopsisModel;
  visionModelInput.placeholder = meta.modelPlaceholder;
  visionModelInput.value = slot.visionModel || slot.synopsisModel || DEFAULT_PROVIDER_PROFILES[preset].visionModel;

  if (meta.keyUrl) {
    getKeyLink.href = meta.keyUrl;
    getKeyLink.classList.remove('hidden');
  } else {
    getKeyLink.classList.add('hidden');
  }

  const isCustom = preset === 'custom';
  apiBaseField.classList.toggle('hidden', !isCustom);
  if (isCustom) {
    apiBaseInput.value = slot.apiBase ?? '';
  }

  if (preset === 'openrouter') {
    synopsisModelInput.setAttribute('list', 'synopsis-presets');
    visionModelInput.setAttribute('list', 'vision-presets');
  } else if (preset === 'opencode_zen') {
    synopsisModelInput.setAttribute('list', 'opencode-synopsis-presets');
    visionModelInput.setAttribute('list', 'opencode-vision-presets');
  } else {
    synopsisModelInput.removeAttribute('list');
    visionModelInput.removeAttribute('list');
  }
  updateTabIndicators();
}

function resolveTabEndpoint(
  preset: ProviderPreset
): { ok: true; preset: ProviderPreset; apiBase: string } | { ok: false; error: string } {
  if (preset === 'openrouter') {
    return { ok: true, preset, apiBase: PROVIDER_PRESETS.openrouter.apiBase };
  }
  if (preset === 'opencode_zen') {
    return { ok: true, preset, apiBase: PROVIDER_PRESETS.opencode_zen.apiBase };
  }
  const checked = validateApiBase(draftProviders.custom.apiBase, { allowEmpty: false });
  if (!checked.ok) {
    return { ok: false, error: checked.error };
  }
  draftProviders.custom.apiBase = checked.url;
  return { ok: true, preset: 'custom', apiBase: checked.url };
}

async function notifyActiveTab(payload: Record<string, unknown>): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id !== undefined) {
    chrome.tabs.sendMessage(tab.id, payload).catch(() => {});
  }
}

function renderTabState(state: ReaderTabState, settings: Settings): void {
  currentTabState = state;
  const chain = resolveProviderChain(settings);
  const hasKey = chain.length > 0;
  const inCooldown = state.cooldownUntil > Date.now();

  statusPill.className = 'pill';
  if (!hasKey) {
    statusPill.textContent = 'Needs Key';
    statusPill.classList.add('warn');
  } else if (inCooldown) {
    const secs = Math.max(1, Math.ceil((state.cooldownUntil - Date.now()) / 1000));
    statusPill.textContent = `Paused (${secs}s)`;
    statusPill.classList.add('warn');
  } else {
    statusPill.textContent = chain.length > 1 ? 'Ready · Dual' : 'Ready';
    statusPill.classList.add('active');
  }

  const hotkeyLabel = settings.hotkey === 'Control' ? 'Ctrl' : settings.hotkey;
  if (state.seriesId) {
    seriesTitleEl.textContent = `${state.seriesTitle} · Ch. ${state.ch}`;
    seriesMetaEl.textContent = `${state.rosterCount} roster chars · Ch. 1–${state.ch} mode · Press ${hotkeyLabel}`;
    overrideSeriesInput.value = state.seriesTitle;
    overrideChInput.value = String(state.ch);
  } else {
    seriesTitleEl.textContent = 'No manga chapter detected';
    seriesMetaEl.textContent = state.host
      ? `On ${state.host} — open a chapter or click Edit.`
      : 'Open a chapter on comix.to, MangaDex, or atsu.moe.';
  }

  const tabActionsEl = enableHostBtn.parentElement;
  const showEnable = Boolean(state.host && !state.enabledHost);
  const showShield = Boolean(state.seriesId);
  enableHostBtn.classList.toggle('hidden', !showEnable);
  if (showEnable) enableHostBtn.textContent = `Enable on ${state.host}`;
  shieldRow.classList.toggle('hidden', !showShield);
  if (showShield) spoilerShieldChk.checked = Boolean(state.spoilerShieldEnabled);
  tabActionsEl?.classList.toggle('hidden', !showEnable && !showShield);
}

async function refreshLibrary(): Promise<void> {
  const series = await sendMsg<Array<SeriesRecord & { rosterCount: number }>>({ type: 'LIST_SERIES' });
  libraryList.replaceChildren();
  if (!series.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'No cached series yet.';
    libraryList.appendChild(li);
    return;
  }

  for (const s of series) {
    const li = document.createElement('li');
    li.className = 'library-item';

    const info = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'library-item-title';
    title.textContent = s.title;
    const sub = document.createElement('div');
    sub.className = 'muted';
    sub.textContent = `${s.rosterCount} cast portraits · Ch. ${s.highestCh}`;
    info.append(title, sub);

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'btn secondary';
    clearBtn.textContent = 'Clear';
    clearBtn.addEventListener('click', async () => {
      clearBtn.disabled = true;
      await sendMsg({ type: 'CLEAR_SERIES', seriesId: s.id });
      await refreshAll();
    });

    li.append(info, clearBtn);
    libraryList.appendChild(li);
  }
}

function renderTelemetry(t: TelemetrySummary): void {
  telemetryLineEl.textContent =
    t.count > 0
      ? `${t.todayCalls} API calls today · p50 ${t.p50TotalMs}ms · p95 ${t.p95TotalMs}ms`
      : `${t.todayCalls} API calls today`;
}

async function refreshAll(preserveEditingTab = false): Promise<void> {
  try {
    const [rawSettings, tabState, telemetry, localOcr] = await Promise.all([
      sendMsg<Settings>({ type: 'GET_SETTINGS' }),
      sendMsg<ReaderTabState>({ type: 'GET_TAB_STATE' }),
      sendMsg<TelemetrySummary>({ type: 'GET_TELEMETRY' }).catch(() => null),
      sendMsg<{ status: string; initMs?: number; error?: string }>({ type: 'GET_LOCAL_OCR_STATUS' }).catch(() => null),
    ]);
    const settings = normalizeSettingsProviders(rawSettings);
    draftProviders = {
      openrouter: { ...settings.providers!.openrouter },
      opencode_zen: { ...settings.providers!.opencode_zen },
      custom: { ...settings.providers!.custom },
    };
    primaryProviderSelect.value = settings.activeProvider!;
    fallbackProviderSelect.value = settings.fallbackProvider ?? 'none';
    const nextTab = preserveEditingTab ? editingProvider : settings.activeProvider!;
    applyProviderUi(nextTab);
    hotkeySelect.value = settings.hotkey;
    localOcrChk.checked = settings.enableLocalOcr !== false;

    if (localOcr) {
      const label =
        localOcr.status === 'ready'
          ? localOcr.initMs
            ? `Ready (${localOcr.initMs}ms init)`
            : 'Ready'
          : localOcr.status === 'loading'
            ? 'Loading…'
            : localOcr.status === 'disabled'
              ? 'Off (Vision only)'
              : localOcr.status === 'error'
                ? `Fallback (${localOcr.error || 'unavailable'})`
                : 'Standby (loads on chapter)';
      localOcrLabel.textContent = `Local OCR (PP-OCRv6 Small): ${label}`;
    }

    renderTabState(tabState, settings);
    if (telemetry) renderTelemetry(telemetry);
    await refreshLibrary();
  } catch (err) {
    statusPill.className = 'pill warn';
    statusPill.textContent = 'Error';
    setSettingsStatus(err instanceof Error ? err.message : 'Background unavailable.', 'error');
  }
}

toggleOverrideBtn.addEventListener('click', () => {
  overrideForm.classList.toggle('hidden');
});

overrideForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = overrideSeriesInput.value.trim();
  const ch = Number.parseFloat(overrideChInput.value);
  if (!title || !Number.isFinite(ch)) return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let resolvedSeriesId = '';
  if (tab?.url) {
    const reg = await sendMsg<{ detected?: { seriesId: string } | null }>({
      type: 'REGISTER_READER_PAGE',
      url: tab.url,
      title: tab.title ?? '',
      seriesOverride: title,
      chOverride: ch,
      tabId: tab.id,
    }).catch(() => null);
    resolvedSeriesId = reg?.detected?.seriesId ?? '';
  }
  await notifyActiveTab({ type: 'FORCE_OVERRIDE', seriesId: resolvedSeriesId, seriesTitle: title, ch });
  overrideForm.classList.add('hidden');
  await refreshAll(true);
});

enableHostBtn.addEventListener('click', async () => {
  if (!currentTabState?.host) return;
  await sendMsg({ type: 'ENABLE_HOST', host: currentTabState.host });
  await notifyActiveTab({ type: 'HOST_ENABLED' });
  await refreshAll(true);
});

for (const btn of providerTabBtns) {
  btn.addEventListener('click', () => {
    captureCurrentTabDraft();
    applyProviderUi(btn.dataset.provider as ProviderPreset);
    setSettingsStatus('');
  });
}

primaryProviderSelect.addEventListener('change', () => {
  const nextPrimary = primaryProviderSelect.value as ProviderPreset;
  if (fallbackProviderSelect.value === nextPrimary) {
    fallbackProviderSelect.value = 'none';
  }
});

fallbackProviderSelect.addEventListener('change', () => {
  if (fallbackProviderSelect.value === primaryProviderSelect.value) {
    fallbackProviderSelect.value = 'none';
  }
});

toggleKeyBtn.addEventListener('click', () => {
  const isPwd = apiKeyInput.type === 'password';
  apiKeyInput.type = isPwd ? 'text' : 'password';
  toggleKeyBtn.textContent = isPwd ? 'Hide' : 'Show';
  toggleKeyBtn.setAttribute('aria-pressed', String(isPwd));
});

spoilerShieldChk.addEventListener('change', async () => {
  if (!currentTabState?.seriesId) return;
  await sendMsg({
    type: 'SET_SPOILER_SHIELD',
    seriesId: currentTabState.seriesId,
    enabled: spoilerShieldChk.checked,
  });
});

async function persistFormSettings(autoLinkFallback = false): Promise<Settings | null> {
  captureCurrentTabDraft();

  // Validate Custom URL only if Custom has a key or is selected for routing
  const customActive =
    editingProvider === 'custom' ||
    primaryProviderSelect.value === 'custom' ||
    fallbackProviderSelect.value === 'custom' ||
    Boolean(draftProviders.custom.apiKey);
  if (customActive && (draftProviders.custom.apiKey || editingProvider === 'custom')) {
    const customCheck = validateApiBase(draftProviders.custom.apiBase, { allowEmpty: false });
    if (!customCheck.ok) {
      setSettingsStatus(customCheck.error, 'error');
      if (editingProvider === 'custom') apiBaseInput.focus();
      return null;
    }
    draftProviders.custom.apiBase = customCheck.url;
  }

  for (const preset of ['openrouter', 'opencode_zen', 'custom'] as const) {
    const slot = draftProviders[preset];
    if (!slot.synopsisModel && preset !== 'custom') {
      slot.synopsisModel = DEFAULT_PROVIDER_PROFILES[preset].synopsisModel;
    }
    if (!slot.visionModel) {
      slot.visionModel = slot.synopsisModel || DEFAULT_PROVIDER_PROFILES[preset].visionModel;
    }
  }

  if (editingProvider === 'custom' && draftProviders.custom.apiKey && !draftProviders.custom.synopsisModel) {
    setSettingsStatus('Enter a model ID for your custom provider.', 'error');
    synopsisModelInput.focus();
    return null;
  }

  let primary = primaryProviderSelect.value as ProviderPreset;
  let fallback = fallbackProviderSelect.value as ProviderPreset | 'none';
  // If user configured a key on the currently-edited tab while primary has no key, make this tab primary
  if (draftProviders[editingProvider].apiKey && !draftProviders[primary].apiKey) {
    primary = editingProvider;
    primaryProviderSelect.value = primary;
  }
  // If user just configured a second provider and Auto-Fallback was None, wire both automatically
  if (autoLinkFallback && fallback === 'none') {
    const otherConfigured = (['openrouter', 'opencode_zen', 'custom'] as const).find(
      (p) => p !== primary && Boolean(draftProviders[p].apiKey)
    );
    if (otherConfigured) {
      fallback = otherConfigured;
      fallbackProviderSelect.value = fallback;
    }
  }
  if (fallback === primary) fallback = 'none';

  const saved = await sendMsg<Settings>({
    type: 'SAVE_SETTINGS',
    settings: {
      activeProvider: primary,
      fallbackProvider: fallback,
      providers: draftProviders,
      hotkey: hotkeySelect.value as HotkeyOption,
      enableLocalOcr: localOcrChk.checked,
    },
  });
  await notifyActiveTab({ type: 'SETTINGS_UPDATED', settings: saved });
  updateTabIndicators();
  return saved;
}

saveSettingsBtn.addEventListener('click', async () => {
  try {
    const saved = await persistFormSettings(true);
    if (!saved) return;
    const chain = resolveProviderChain(saved);
    setSettingsStatus(chain.length > 1 ? 'Saved (Dual-provider active).' : 'Saved.', 'ok');
    if (currentTabState) renderTabState(currentTabState, saved);
  } catch (err) {
    setSettingsStatus(err instanceof Error ? err.message : 'Failed to save settings.', 'error');
  }
});

testKeyBtn.addEventListener('click', async () => {
  captureCurrentTabDraft();
  const endpoint = resolveTabEndpoint(editingProvider);
  if (!endpoint.ok) {
    setSettingsStatus(endpoint.error, 'error');
    if (editingProvider === 'custom') apiBaseInput.focus();
    return;
  }
  const providerName = PROVIDER_PRESETS[editingProvider].label;
  const slot = draftProviders[editingProvider];
  if (!slot.apiKey) {
    setSettingsStatus(`Enter your ${providerName} API key first.`, 'error');
    apiKeyInput.focus();
    return;
  }
  const model = slot.synopsisModel || DEFAULT_PROVIDER_PROFILES[editingProvider].synopsisModel;
  if (!model) {
    setSettingsStatus('Enter a model ID for this provider.', 'error');
    synopsisModelInput.focus();
    return;
  }
  testKeyBtn.disabled = true;
  setSettingsStatus(`Verifying ${providerName}…`);
  try {
    const res = await sendMsg<{ ok: boolean; latencyMs: number }>({
      type: 'TEST_API_KEY',
      apiKey: slot.apiKey,
      apiBase: endpoint.apiBase,
      model,
    });
    const saved = await persistFormSettings(true);
    if (!saved) return;
    await refreshAll(true);
    setSettingsStatus(`${providerName} verified (${res.latencyMs}ms)`, 'ok');
  } catch (err) {
    setSettingsStatus(err instanceof Error ? err.message : 'Verification failed.', 'error');
  } finally {
    testKeyBtn.disabled = false;
  }
});

void refreshAll();
