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

export interface Settings {
  apiKey: string;
  apiBase?: string;
  hotkey: HotkeyOption;
  synopsisModel: string;
  visionModel: string;
  enabledHosts: string[];
  enableLocalOcr?: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  apiKey: '',
  apiBase: 'https://openrouter.ai/api/v1',
  hotkey: 'Shift',
  synopsisModel: 'meta-llama/llama-3.3-70b-instruct',
  visionModel: 'meta-llama/llama-4-scout',
  enabledHosts: ['comix.to', 'mangadex.org', 'atsu.moe'],
  enableLocalOcr: true,
};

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
  | { type: 'STAGE_NO_NAME'; reqId: string; message: string }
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
