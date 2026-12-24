import type { LookupTimingSample, TelemetrySummary } from './telemetry';

export interface Spot {
  ch: number;
  img: number;
}

export interface SeriesRecord {
  id: string;
  title: string;
  anilistMediaId?: number | null;
  hasTimeskipTag?: boolean;
  highestCh: number;
  createdAt: number;
  updatedAt: number;
}

export type HotkeyOption = 'Shift' | 'Alt' | 'Control';

export type ProviderPreset = 'openrouter' | 'opencode_zen' | 'custom';

export const PROVIDER_PRESETS = {
  openrouter: {
    id: 'openrouter' as const,
    label: 'OpenRouter',
    apiBase: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/keys',
    keyLabel: 'OpenRouter API Key',
    keyPlaceholder: 'sk-or-v1-...',
    synopsisLabel: 'Synopsis Model (Ch. 1–N, latency-routed)',
    modelPlaceholder: 'deepseek/deepseek-v4.1-flash-1214',
  },
  opencode_zen: {
    id: 'opencode_zen' as const,
    label: 'OpenCode Zen',
    apiBase: 'https://opencode.ai/zen/v1',
    keyUrl: 'https://opencode.ai/auth',
    keyLabel: 'OpenCode Zen API Key',
    keyPlaceholder: 'Paste OpenCode API key',
    synopsisLabel: 'Synopsis Model (Ch. 1–N)',
    modelPlaceholder: 'deepseek-v4.1-flash',
  },
  custom: {
    id: 'custom' as const,
    label: 'Custom (OpenAI-compatible)',
    apiBase: '',
    keyUrl: '',
    keyLabel: 'API Key',
    keyPlaceholder: 'Bearer API key',
    synopsisLabel: 'Synopsis Model (Ch. 1–N)',
    modelPlaceholder: 'Enter model ID',
  },
} as const;

export function validateApiBase(
  apiBase?: string,
  opts?: { allowEmpty?: boolean }
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = apiBase?.trim() ?? '';
  if (!trimmed) {
    if (opts?.allowEmpty) {
      return { ok: true, url: PROVIDER_PRESETS.openrouter.apiBase };
    }
    return {
      ok: false,
      error: 'Enter a Base URL (https://..., http://127.0.0.1..., or http://localhost...).',
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: 'Base URL must be a valid URL (https://..., http://127.0.0.1..., or http://localhost...).',
    };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Base URL must not include embedded credentials.' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'Base URL must not include query parameters or fragments.' };
  }
  const host = parsed.hostname.toLowerCase();
  const isHttps = parsed.protocol === 'https:';
  const isLocalHttp = parsed.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost');
  if (!isHttps && !isLocalHttp) {
    return {
      ok: false,
      error: 'Base URL must use https:// (or http://127.0.0.1 / http://localhost).',
    };
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return { ok: true, url: `${parsed.origin}${normalizedPath}` };
}

export function isOpenRouterUrl(base: string): boolean {
  try {
    const parsed = new URL(base);
    return parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'openrouter.ai';
  } catch {
    return false;
  }
}

export function isOpenCodeZenUrl(base: string): boolean {
  try {
    const parsed = new URL(base);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === 'opencode.ai' &&
      /^\/(?:zen|inference)(?:\/|$)/i.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export function detectProviderPreset(apiBase?: string): ProviderPreset {
  const check = validateApiBase(apiBase, { allowEmpty: true });
  if (!check.ok) return 'custom';
  if (check.url.toLowerCase() === PROVIDER_PRESETS.openrouter.apiBase.toLowerCase()) return 'openrouter';
  if (isOpenCodeZenUrl(check.url)) return 'opencode_zen';
  return 'custom';
}

export function getProviderDisplayName(apiBase?: string): string {
  const check = validateApiBase(apiBase, { allowEmpty: true });
  if (!check.ok) return 'API provider';
  if (isOpenRouterUrl(check.url)) return 'OpenRouter';
  if (isOpenCodeZenUrl(check.url)) return 'OpenCode Zen';
  return 'API provider';
}

export interface ProviderProfile {
  apiKey: string;
  apiBase?: string;
  synopsisModel: string;
  visionModel: string;
}

export const DEFAULT_PROVIDER_PROFILES: Record<ProviderPreset, ProviderProfile> = {
  openrouter: {
    apiKey: '',
    apiBase: PROVIDER_PRESETS.openrouter.apiBase,
    synopsisModel: 'deepseek/deepseek-v4.1-flash-1214',
    visionModel: 'deepseek/deepseek-v4.1-flash-1214',
  },
  opencode_zen: {
    apiKey: '',
    apiBase: PROVIDER_PRESETS.opencode_zen.apiBase,
    synopsisModel: 'deepseek-v4.1-flash',
    visionModel: 'deepseek-v4.1-flash',
  },
  custom: {
    apiKey: '',
    apiBase: '',
    synopsisModel: '',
    visionModel: '',
  },
};

export interface Settings {
  apiKey: string;
  apiBase?: string;
  hotkey: HotkeyOption;
  synopsisModel: string;
  visionModel: string;
  enabledHosts: string[];
  enableLocalOcr?: boolean;
  activeProvider?: ProviderPreset;
  fallbackProvider?: ProviderPreset | 'none';
  providers?: Record<ProviderPreset, ProviderProfile>;
}

export const DEFAULT_SETTINGS: Settings = {
  apiKey: '',
  apiBase: 'https://openrouter.ai/api/v1',
  hotkey: 'Shift',
  synopsisModel: 'deepseek/deepseek-v4.1-flash-1214',
  visionModel: 'deepseek/deepseek-v4.1-flash-1214',
  enabledHosts: ['comix.to', 'mangadex.org', 'atsu.moe'],
  enableLocalOcr: true,
  activeProvider: 'openrouter',
  fallbackProvider: 'none',
  providers: {
    openrouter: { ...DEFAULT_PROVIDER_PROFILES.openrouter },
    opencode_zen: { ...DEFAULT_PROVIDER_PROFILES.opencode_zen },
    custom: { ...DEFAULT_PROVIDER_PROFILES.custom },
  },
};

export interface ResolvedProviderEndpoint {
  preset: ProviderPreset;
  apiKey: string;
  apiBase: string;
  synopsisModel: string;
  visionModel: string;
}

export function normalizeSettingsProviders(raw: Partial<Settings>): Settings {
  const legacyPreset = detectProviderPreset(raw.apiBase);
  const activeProvider: ProviderPreset =
    raw.activeProvider === 'openrouter' || raw.activeProvider === 'opencode_zen' || raw.activeProvider === 'custom'
      ? raw.activeProvider
      : legacyPreset;

  const incoming = raw.providers;
  const providers: Record<ProviderPreset, ProviderProfile> = {
    openrouter: {
      ...DEFAULT_PROVIDER_PROFILES.openrouter,
      ...(incoming?.openrouter ?? {}),
      apiBase: PROVIDER_PRESETS.openrouter.apiBase,
    },
    opencode_zen: {
      ...DEFAULT_PROVIDER_PROFILES.opencode_zen,
      ...(incoming?.opencode_zen ?? {}),
      apiBase: PROVIDER_PRESETS.opencode_zen.apiBase,
    },
    custom: {
      ...DEFAULT_PROVIDER_PROFILES.custom,
      ...(incoming?.custom ?? {}),
    },
  };

  // Backfill legacy top-level credentials into their provider slot if providers map wasn't stored yet
  if (!incoming && (raw.apiKey || raw.synopsisModel || raw.visionModel || raw.apiBase)) {
    const slot = providers[legacyPreset];
    if (raw.apiKey) slot.apiKey = raw.apiKey;
    if (raw.synopsisModel) slot.synopsisModel = raw.synopsisModel;
    if (raw.visionModel) slot.visionModel = raw.visionModel;
    if (legacyPreset === 'custom' && raw.apiBase) slot.apiBase = raw.apiBase;
  }

  // Ensure openrouter/opencode_zen defaults aren't accidentally blank
  if (!providers.openrouter.synopsisModel) providers.openrouter.synopsisModel = DEFAULT_PROVIDER_PROFILES.openrouter.synopsisModel;
  if (!providers.openrouter.visionModel) providers.openrouter.visionModel = providers.openrouter.synopsisModel;
  if (!providers.opencode_zen.synopsisModel) providers.opencode_zen.synopsisModel = DEFAULT_PROVIDER_PROFILES.opencode_zen.synopsisModel;
  if (!providers.opencode_zen.visionModel) providers.opencode_zen.visionModel = providers.opencode_zen.synopsisModel;

  let fallbackProvider: ProviderPreset | 'none' =
    raw.fallbackProvider === 'openrouter' ||
    raw.fallbackProvider === 'opencode_zen' ||
    raw.fallbackProvider === 'custom' ||
    raw.fallbackProvider === 'none'
      ? raw.fallbackProvider
      : 'none';
  if (fallbackProvider === activeProvider) fallbackProvider = 'none';

  const activeSlot = providers[activeProvider];
  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    activeProvider,
    fallbackProvider,
    providers,
    apiKey: activeSlot.apiKey,
    apiBase: activeSlot.apiBase || (activeProvider === 'custom' ? '' : PROVIDER_PRESETS[activeProvider].apiBase),
    synopsisModel: activeSlot.synopsisModel,
    visionModel: activeSlot.visionModel || activeSlot.synopsisModel,
  };
}

export function resolveProviderChain(settings: Settings): ResolvedProviderEndpoint[] {
  const norm = normalizeSettingsProviders(settings);
  const order: ProviderPreset[] = [norm.activeProvider!];
  if (norm.fallbackProvider && norm.fallbackProvider !== 'none' && norm.fallbackProvider !== norm.activeProvider) {
    order.push(norm.fallbackProvider);
  }
  const out: ResolvedProviderEndpoint[] = [];
  for (const preset of order) {
    const p = norm.providers![preset];
    if (!p?.apiKey?.trim()) continue;
    const baseRaw = preset === 'custom' ? p.apiBase : PROVIDER_PRESETS[preset].apiBase;
    const baseCheck = validateApiBase(baseRaw, { allowEmpty: preset !== 'custom' });
    if (!baseCheck.ok) continue;
    const synopsisModel = p.synopsisModel.trim() || DEFAULT_PROVIDER_PROFILES[preset].synopsisModel;
    if (!synopsisModel) continue;
    out.push({
      preset,
      apiKey: p.apiKey.trim(),
      apiBase: baseCheck.url,
      synopsisModel,
      visionModel: p.visionModel.trim() || synopsisModel,
    });
  }
  return out;
}

export interface ResolvedPortrait {
  ch: number;
  dataUrl: string;
  source: 'AniList' | 'MAL';
}

export interface ResolvedCharacter {
  charId: string;
  canonicalName: string;
  bio: string;
  chapterContext?: string;
  portraits: ResolvedPortrait[];
  portraitBlockedReason?: 'spoiler_alias' | 'ambiguous' | 'shield';
  portraitShielded?: boolean;
}

export interface RosterEntry {
  name: string;
  alternatives: string[];
  alternativeSpoiler?: string[];
  description?: string;
  favourites?: number;
  imageUrl: string;
  source: 'AniList' | 'MAL';
}

export interface SeriesRosterRecord {
  seriesId: string;
  anilistMediaId: number | null;
  malId: number | null;
  hasTimeskipTag?: boolean;
  roster: RosterEntry[];
  fetchedAt: number;
}

export interface PortraitCacheRecord {
  url: string;
  seriesId: string;
  seriesKeys?: string[];
  blob: Blob;
  cachedAt: number;
}

export interface OcrBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrTextItem {
  text: string;
  box: OcrBox;
  confidence: number;
}

export interface LocalSearchResult {
  nameKey: string;
  displayName: string;
  portraitDataUrl?: string;
  portraitSource?: 'AniList' | 'MAL';
}

export type PortLookupRequest =
  | {
      type: 'START_CROP_LOOKUP';
      reqId: string;
      seriesId: string;
      seriesTitle: string;
      spot: Spot;
      imgKey?: string;
      cleanCropDataUrl?: string;
      reticleCropDataUrl?: string;
      captureViewport?: {
        clientX: number;
        clientY: number;
        viewW: number;
        viewH: number;
        dpr: number;
      };
      forceVision?: boolean;
    }
  | {
      type: 'START_NAME_LOOKUP';
      reqId: string;
      seriesId: string;
      seriesTitle: string;
      name: string;
      otherNames?: string[];
      spot: Spot;
    }
  | {
      type: 'CANCEL_LOOKUP';
      reqId: string;
    };

export type PortLookupEvent =
  | { type: 'STAGE_MATCH'; reqId: string; response: LookupResponse; bioPending?: boolean }
  | { type: 'STAGE_BIO_DELTA'; reqId: string; delta: string; fullBio: string }
  | { type: 'STAGE_BIO'; reqId: string; bio: string }
  | { type: 'STAGE_PORTRAIT'; reqId: string; portrait: ResolvedPortrait }
  | {
      type: 'STAGE_NO_NAME';
      reqId: string;
      message: string;
      canRetryVision?: boolean;
      bubbleText?: string;
      suggestedWords?: string[];
    }
  | { type: 'STAGE_ERROR'; reqId: string; response: LookupResponse }
  | { type: 'STAGE_DONE'; reqId: string };

export interface LookupResponse {
  status: 'match' | 'no_key' | 'rate_limited' | 'safety_blocked' | 'ambiguous' | 'error';
  queryName?: string;
  otherNames?: string[];
  candidates?: ResolvedCharacter[];
  currentCh?: number;
  cooldownUntil?: number;
  message?: string;
}

export interface ReaderTabState {
  seriesId: string;
  seriesTitle: string;
  ch: number;
  enabledHost: boolean;
  host: string;
  rosterCount: number;
  highestCh: number;
  cooldownUntil: number;
  spoilerShieldEnabled?: boolean;
}

export type ExtMessage =
  | { type: 'GET_SETTINGS' }
  | { type: 'SAVE_SETTINGS'; settings: Partial<Settings> }
  | { type: 'TEST_API_KEY'; apiKey: string; apiBase?: string; model?: string }
  | { type: 'CHECK_HOST_ENABLED'; host: string }
  | { type: 'ENABLE_HOST'; host: string }
  | {
      type: 'REGISTER_READER_PAGE';
      url: string;
      title: string;
      ogTitle?: string;
      domHeading?: string;
      seriesOverride?: string;
      chOverride?: number;
      tabId?: number;
    }
  | { type: 'LOOKUP_NAME'; seriesId: string; seriesTitle?: string; name: string; otherNames?: string[]; spot: Spot }
  | { type: 'GET_TAB_STATE'; tabId?: number }
  | { type: 'GET_TELEMETRY' }
  | { type: 'RECORD_TELEMETRY'; sample: LookupTimingSample }
  | { type: 'LIST_SERIES' }
  | { type: 'CLEAR_SERIES'; seriesId: string }
  | { type: 'SW_CAPTURE_AND_CROP'; clientX: number; clientY: number; viewW: number; viewH: number; dpr: number }
  | { type: 'SEARCH_LOCAL_CHARACTERS'; seriesId: string; query: string }
  | { type: 'GET_LOCAL_OCR_STATUS' }
  | { type: 'SET_SPOILER_SHIELD'; seriesId: string; enabled: boolean }
  | { type: 'OFFSCREEN_OCR_WARMUP'; target: 'offscreen' }
  | { type: 'OFFSCREEN_OCR_RUN'; target: 'offscreen'; imageDataUrl: string };

export type { TelemetrySummary };
