import type { ExtMessage, HotkeyOption, ReaderTabState, SeriesRecord, Settings, TelemetrySummary } from '../shared/types';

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

const apiKeyInput = document.getElementById('api-key') as HTMLInputElement;
const toggleKeyBtn = document.getElementById('toggle-key') as HTMLButtonElement;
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

async function notifyActiveTab(payload: Record<string, unknown>): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id !== undefined) {
    chrome.tabs.sendMessage(tab.id, payload).catch(() => {});
  }
}

function renderTabState(state: ReaderTabState, settings: Settings): void {
  currentTabState = state;
  const hasKey = Boolean(settings.apiKey);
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
    statusPill.textContent = 'Ready';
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

async function refreshAll(): Promise<void> {
  try {
    const [settings, tabState, telemetry, localOcr] = await Promise.all([
      sendMsg<Settings>({ type: 'GET_SETTINGS' }),
      sendMsg<ReaderTabState>({ type: 'GET_TAB_STATE' }),
      sendMsg<TelemetrySummary>({ type: 'GET_TELEMETRY' }).catch(() => null),
      sendMsg<{ status: string; initMs?: number; error?: string }>({ type: 'GET_LOCAL_OCR_STATUS' }).catch(() => null),
    ]);
    apiKeyInput.value = settings.apiKey;
    synopsisModelInput.value = settings.synopsisModel;
    visionModelInput.value = settings.visionModel;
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
    settingsStatus.textContent = err instanceof Error ? err.message : 'Background unavailable.';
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
  await refreshAll();
});

enableHostBtn.addEventListener('click', async () => {
  if (!currentTabState?.host) return;
  await sendMsg({ type: 'ENABLE_HOST', host: currentTabState.host });
  await notifyActiveTab({ type: 'HOST_ENABLED' });
  await refreshAll();
});

toggleKeyBtn.addEventListener('click', () => {
  const isPwd = apiKeyInput.type === 'password';
  apiKeyInput.type = isPwd ? 'text' : 'password';
  toggleKeyBtn.textContent = isPwd ? 'Hide' : 'Show';
});

spoilerShieldChk.addEventListener('change', async () => {
  if (!currentTabState?.seriesId) return;
  await sendMsg({
    type: 'SET_SPOILER_SHIELD',
    seriesId: currentTabState.seriesId,
    enabled: spoilerShieldChk.checked,
  });
});

async function persistFormSettings(): Promise<Settings> {
  const saved = await sendMsg<Settings>({
    type: 'SAVE_SETTINGS',
    settings: {
      apiKey: apiKeyInput.value.trim(),
      hotkey: hotkeySelect.value as HotkeyOption,
      synopsisModel: synopsisModelInput.value.trim() || 'meta-llama/llama-3.3-70b-instruct',
      visionModel: visionModelInput.value.trim() || 'meta-llama/llama-4-scout',
      enableLocalOcr: localOcrChk.checked,
    },
  });
  await notifyActiveTab({ type: 'SETTINGS_UPDATED', settings: saved });
  return saved;
}

saveSettingsBtn.addEventListener('click', async () => {
  const saved = await persistFormSettings();
  settingsStatus.textContent = 'Saved.';
  if (currentTabState) renderTabState(currentTabState, saved);
});

testKeyBtn.addEventListener('click', async () => {
  const key = apiKeyInput.value.trim();
  if (!key) {
    settingsStatus.textContent = 'Enter an OpenRouter key first.';
    return;
  }
  testKeyBtn.disabled = true;
  settingsStatus.textContent = 'Verifying…';
  try {
    const model = synopsisModelInput.value.trim() || 'meta-llama/llama-3.3-70b-instruct';
    const res = await sendMsg<{ ok: boolean; latencyMs: number }>({
      type: 'TEST_API_KEY',
      apiKey: key,
      model,
    });
    await persistFormSettings();
    await refreshAll();
    settingsStatus.textContent = `Verified (${res.latencyMs}ms)`;
  } catch (err) {
    settingsStatus.textContent = err instanceof Error ? err.message : 'Verification failed.';
  } finally {
    testKeyBtn.disabled = false;
  }
});

void refreshAll();
