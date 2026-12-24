import { isAmbiguousTitle, normalizeName, stripHonorifics } from '../shared/spot';
import type { RosterEntry, SeriesRosterRecord } from '../shared/types';
import {
  blobToDataUrl,
  getCachedPortrait,
  getSeriesGeneration,
  getSeriesRoster,
  putCachedPortrait,
  putSeriesRoster,
} from './db';
import { cleanReferenceBio } from './openrouter';

const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const JIKAN_BASE = 'https://api.jikan.moe/v4';
const ROSTER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const NEGATIVE_ROSTER_TTL_MS = 5 * 60 * 1000;

const ANILIST_ROSTER_TIMEOUT_MS = 5000;
const ANILIST_CHAR_TIMEOUT_MS = 3500;
const PORTRAIT_DOWNLOAD_TIMEOUT_MS = 5000;
const JIKAN_TOTAL_TIMEOUT_MS = 4500;
const PREWARM_PRIORITY_LIMIT = 25;
const PREWARM_PORTRAIT_LIMIT = 60;
const PREWARM_CONCURRENCY = 4;

let anilistCooldownUntil = 0;
let jikanCooldownUntil = 0;

export function resetPortraitRateLimits(): void {
  anilistCooldownUntil = 0;
  jikanCooldownUntil = 0;
}

interface PortraitFlightMaps {
  rosters: Map<string, Promise<SeriesRosterRecord | null>>;
  downloads: Map<string, Promise<{ blob: Blob; dataUrl: string } | null>>;
  negativeMisses: Map<string, number>;
}

const flightsByDb = new WeakMap<IDBDatabase, PortraitFlightMaps>();

function getFlights(db: IDBDatabase): PortraitFlightMaps {
  let maps = flightsByDb.get(db);
  if (!maps) {
    maps = { rosters: new Map(), downloads: new Map(), negativeMisses: new Map() };
    flightsByDb.set(db, maps);
  }
  return maps;
}

export function clearPortraitFlightCaches(db: IDBDatabase, seriesId?: string): void {
  const maps = flightsByDb.get(db);
  if (!maps) return;
  if (seriesId) {
    maps.negativeMisses.delete(seriesId);
  } else {
    maps.negativeMisses.clear();
  }
}

export function flipMalName(name: string): string {
  const parts = name.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 2) return `${parts[1]} ${parts[0]}`;
  return name.trim();
}

export function foldRomanization(norm: string): string {
  return norm
    .replace(/ou/g, 'o')
    .replace(/oo/g, 'o')
    .replace(/uu/g, 'u')
    .replace(/ii/g, 'i')
    .replace(/c(?=[aou])/g, 'k');
}

function foldKoreanToken(tok: string): string {
  if (tok.length < 4) return tok;
  return tok
    .replace(/yeong/g, 'yung')
    .replace(/young/g, 'yung')
    .replace(/seong/g, 'sung')
    .replace(/jeong/g, 'jung')
    .replace(/hyeon/g, 'hyun')
    .replace(/kyeong/g, 'kyung')
    .replace(/eu/g, 'u')
    .replace(/eo/g, 'u')
    .replace(/ae/g, 'e');
}

export function foldKoreanRomanization(norm: string): string {
  return foldRomanization(norm)
    .split(' ')
    .map(foldKoreanToken)
    .join(' ');
}

export function normalizeMatchName(raw: string): string {
  return normalizeName(flipMalName(stripHonorifics(raw)))
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactName(norm: string): string {
  return norm.replace(/[\s-]+/g, '');
}

export function isPlaceholderPortraitUrl(url?: string | null): boolean {
  if (!url || !url.startsWith('http')) return true;
  return (
    /\/default\.(?:jpg|jpeg|png|webp)(?:\?|$)/i.test(url) ||
    /questionmark|qm_\d+|apple-touch-icon|icon-banned|blank\.gif|no[-_]?image|placeholder/i.test(url)
  );
}

export function cleanSeriesSearchTitle(title: string): string {
  return title
    .replace(/\s*[\[(][^\]\)]*(?:official|colored|colour|digital|scan|manga|manhwa|webtoon|raw)[^\]\)]*[\])]/gi, '')
    .replace(/\s*[-–—:]\s*part\s*\d+$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const NAME_STOP_WORDS = new Set(['the', 'of', 'no', 'and', 'in', 'to']);

function significantTokens(norm: string): string[] {
  return norm.split(' ').filter((t) => t.length >= 2 && !NAME_STOP_WORDS.has(t));
}

export function boundedEditDistance(a: string, b: string, maxDist: number): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;

  const dp: number[][] = Array.from({ length: la + 1 }, () => new Array<number>(lb + 1).fill(0));
  for (let i = 0; i <= la; i++) dp[i][0] = i;
  for (let j = 0; j <= lb; j++) dp[0][j] = j;

  for (let i = 1; i <= la; i++) {
    let rowMin = maxDist + 1;
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[la][lb];
}

function ocrDigitVariants(token: string): string[] {
  if (!/[01]/.test(token)) return [];
  const variants = new Set<string>();
  variants.add(token.replace(/0/g, 'o').replace(/1/g, 'i'));
  variants.add(token.replace(/0/g, 'o').replace(/1/g, 'l'));
  return Array.from(variants);
}

function fuzzyOcrTokenMatch(qt: string, candidateToken: string): boolean {
  if (qt === candidateToken) return true;
  if (qt.length >= 4 && candidateToken.length >= 4) {
    for (const v of ocrDigitVariants(qt)) {
      if (v === candidateToken) return true;
    }
  }
  if (qt.length >= 5 && candidateToken.length >= 5) {
    return boundedEditDistance(qt, candidateToken, 1) <= 1;
  }
  return false;
}

export interface RosterMatchDetail {
  entry: RosterEntry;
  matchVia: 'full' | 'alt';
  score: number;
  tied: boolean;
  /** Other entries that tied on score (e.g. siblings sharing a surname) so we can offer them as clickable tabs. */
  alternateMatches: RosterEntry[];
  hitSpoilerAlt: boolean;
}

function scoreEntryDetailed(
  queryNorm: string,
  queryFold: string,
  entry: RosterEntry
): { score: number; matchVia: 'full' | 'alt' } {
  const fullNorm = normalizeMatchName(entry.name);
  if (!fullNorm) return { score: 0, matchVia: 'full' };
  const fullFold = foldRomanization(fullNorm);
  const queryCompact = compactName(queryFold);
  const fullCompact = compactName(fullFold);

  if (queryNorm === fullNorm) return { score: 100, matchVia: 'full' };
  if (queryFold === fullFold) return { score: 95, matchVia: 'full' };
  if (queryCompact.length >= 4 && queryCompact === fullCompact) return { score: 93, matchVia: 'full' };
  const queryKo = foldKoreanRomanization(queryNorm);
  const fullKo = foldKoreanRomanization(fullNorm);
  if (queryKo !== queryFold || fullKo !== fullFold) {
    if (queryKo === fullKo) return { score: 92, matchVia: 'full' };
    if (compactName(queryKo).length >= 5 && compactName(queryKo) === compactName(fullKo)) {
      return { score: 90, matchVia: 'full' };
    }
  }

  const altNorms = entry.alternatives.map(normalizeMatchName).filter(Boolean);
  for (const alt of altNorms) {
    const altFold = foldRomanization(alt);
    if (queryNorm === alt) return { score: 90, matchVia: 'alt' };
    if (queryFold === altFold) return { score: 86, matchVia: 'alt' };
    if (queryCompact.length >= 4 && queryCompact === compactName(altFold)) return { score: 84, matchVia: 'alt' };
  }

  const qTokens = significantTokens(queryNorm);
  const qFoldTokens = significantTokens(queryFold);
  const fullTokens = fullNorm.split(' ');
  const fullFoldTokens = fullFold.split(' ');

  if (qTokens.length > 0 && qTokens.every((qt) => fullTokens.includes(qt))) {
    return { score: 80 + Math.min(5, qTokens.length), matchVia: 'full' };
  }
  if (qFoldTokens.length > 0 && qFoldTokens.every((qt) => fullFoldTokens.includes(qt))) {
    return { score: 75 + Math.min(5, qFoldTokens.length), matchVia: 'full' };
  }
  if (
    qFoldTokens.length > 0 &&
    qFoldTokens.every((qt) => fullFoldTokens.includes(qt) || (qt.length >= 4 && fullCompact.includes(qt)))
  ) {
    return { score: 72 + Math.min(5, qFoldTokens.length), matchVia: 'full' };
  }

  for (const alt of altNorms) {
    const altFold = foldRomanization(alt);
    const altTokens = alt.split(' ');
    const altFoldTokens = altFold.split(' ');
    const altCompact = compactName(altFold);
    if (qTokens.length > 0 && qTokens.every((qt) => altTokens.includes(qt))) return { score: 68, matchVia: 'alt' };
    if (qFoldTokens.length > 0 && qFoldTokens.every((qt) => altFoldTokens.includes(qt))) return { score: 64, matchVia: 'alt' };
    if (
      qFoldTokens.length > 0 &&
      qFoldTokens.every((qt) => altFoldTokens.includes(qt) || (qt.length >= 4 && altCompact.includes(qt)))
    ) {
      return { score: 62, matchVia: 'alt' };
    }
  }

  if (queryCompact.length >= 7 && fullCompact.length >= 7 && boundedEditDistance(queryCompact, fullCompact, 2) <= 2) {
    return { score: 58, matchVia: 'full' };
  }
  if (qFoldTokens.length > 0 && qFoldTokens.every((qt) => fullFoldTokens.some((ft) => fuzzyOcrTokenMatch(qt, ft)))) {
    return { score: 56, matchVia: 'full' };
  }
  const qKoTokens = significantTokens(queryKo);
  const fullKoTokens = fullKo.split(' ');
  const fullKoCompact = compactName(fullKo);
  if (
    qKoTokens.length > 0 &&
    (queryKo !== queryFold || fullKo !== fullFold) &&
    qKoTokens.every((qt) => fullKoTokens.includes(qt) || (qt.length >= 5 && fullKoCompact.includes(qt)))
  ) {
    return { score: 70 + Math.min(5, qKoTokens.length), matchVia: 'full' };
  }
  for (const alt of altNorms) {
    const altFold = foldRomanization(alt);
    const altFoldTokens = altFold.split(' ');
    const altCompact = compactName(altFold);
    if (queryCompact.length >= 7 && altCompact.length >= 7 && boundedEditDistance(queryCompact, altCompact, 2) <= 2) {
      return { score: 55, matchVia: 'alt' };
    }
    if (qFoldTokens.length > 0 && qFoldTokens.every((qt) => altFoldTokens.some((at) => fuzzyOcrTokenMatch(qt, at)))) {
      return { score: 54, matchVia: 'alt' };
    }
  }

  return { score: 0, matchVia: 'full' };
}

export function hitsSpoilerAlternative(queryNames: string[], entry: RosterEntry): boolean {
  const spoilerAlts = (entry.alternativeSpoiler ?? []).map(normalizeMatchName).filter(Boolean);
  if (spoilerAlts.length === 0) return false;
  for (const rawQ of queryNames) {
    const qNorm = normalizeMatchName(rawQ);
    if (!qNorm) continue;
    const qFold = foldRomanization(qNorm);
    const qCompact = compactName(qFold);
    for (const sAlt of spoilerAlts) {
      const sFold = foldRomanization(sAlt);
      if (qNorm === sAlt || qFold === sFold) return true;
      if (qCompact.length >= 4 && qCompact === compactName(sFold)) return true;
      if (qCompact.length >= 7 && compactName(sFold).length >= 7 && boundedEditDistance(qCompact, compactName(sFold), 2) <= 2) {
        return true;
      }
    }
  }
  return false;
}

export function matchRosterCharacterDetailed(
  queryNames: string[],
  roster: RosterEntry[],
  opts: { allowPlaceholder?: boolean } = {}
): RosterMatchDetail | null {
  const queries = Array.from(new Set(queryNames.map(normalizeMatchName).filter((q) => q.length >= 2)));
  if (queries.length === 0 || roster.length === 0) return null;

  const scored: Array<{ entry: RosterEntry; score: number; matchVia: 'full' | 'alt' }> = [];
  let spoilerHitEntry: RosterEntry | null = null;

  for (const entry of roster) {
    if (hitsSpoilerAlternative(queryNames, entry)) {
      if (!spoilerHitEntry) spoilerHitEntry = entry;
      continue;
    }
    if (!opts.allowPlaceholder && isPlaceholderPortraitUrl(entry.imageUrl)) continue;
    let entryBest = 0;
    let entryVia: 'full' | 'alt' = 'full';
    for (const qNorm of queries) {
      const res = scoreEntryDetailed(qNorm, foldRomanization(qNorm), entry);
      if (res.score > entryBest) {
        entryBest = res.score;
        entryVia = res.matchVia;
      }
    }
    if (entryBest > 0) {
      scored.push({ entry, score: entryBest, matchVia: entryVia });
    }
  }

  if (scored.length === 0) {
    if (spoilerHitEntry) {
      return {
        entry: spoilerHitEntry,
        matchVia: 'alt',
        score: 0,
        tied: false,
        alternateMatches: [],
        hitSpoilerAlt: true,
      };
    }
    return null;
  }

  // Sort by score descending, then AniList favourites descending (main cast wins surname ties)
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.entry.favourites ?? 0) - (a.entry.favourites ?? 0);
  });

  const best = scored[0];
  const bestNorm = normalizeMatchName(best.entry.name);
  const tiedOthers = scored
    .slice(1)
    .filter((s) => s.score === best.score && normalizeMatchName(s.entry.name) !== bestNorm)
    .map((s) => s.entry);

  return {
    entry: best.entry,
    matchVia: best.matchVia,
    score: best.score,
    tied: tiedOthers.length > 0,
    alternateMatches: tiedOthers.slice(0, 3),
    hitSpoilerAlt: Boolean(spoilerHitEntry) || hitsSpoilerAlternative(queryNames, best.entry),
  };
}

export function matchRosterCharacter(queryNames: string[], roster: RosterEntry[]): RosterEntry | null {
  const detail = matchRosterCharacterDetailed(queryNames, roster);
  if (!detail || detail.hitSpoilerAlt) return null;
  return detail.entry;
}

interface AniListCharNode {
  name?: { full?: string; alternative?: string[]; alternativeSpoiler?: string[] };
  description?: string | null;
  favourites?: number;
  image?: { large?: string; medium?: string };
  media?: {
    nodes?: Array<{
      id?: number;
      idMal?: number;
      type?: string;
      title?: { romaji?: string; english?: string };
    }>;
  };
}

function nodeToRosterEntry(node: AniListCharNode): RosterEntry | null {
  const name = node.name?.full?.trim();
  const img = node.image?.large || node.image?.medium || '';
  if (!name) return null;
  const alternativeSpoiler = Array.isArray(node.name?.alternativeSpoiler)
    ? node.name.alternativeSpoiler.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
    : undefined;
  const description = cleanReferenceBio(node.description);
  return {
    name,
    alternatives: Array.isArray(node.name?.alternative)
      ? node.name.alternative.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
      : [],
    ...(alternativeSpoiler && alternativeSpoiler.length > 0 ? { alternativeSpoiler } : {}),
    ...(description ? { description } : {}),
    ...(typeof node.favourites === 'number' ? { favourites: node.favourites } : {}),
    imageUrl: isPlaceholderPortraitUrl(img) ? '' : img,
    source: 'AniList',
  };
}

async function queryAniList<T>(
  query: string,
  variables: Record<string, unknown>,
  timeoutMs = ANILIST_ROSTER_TIMEOUT_MS
): Promise<T | null> {
  if (Date.now() < anilistCooldownUntil) return null;
  try {
    const res = await fetch(ANILIST_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 429) {
      const retryAfter = Number.parseFloat(res.headers.get('Retry-After') ?? '');
      const waitMs = Number.isFinite(retryAfter) ? Math.max(retryAfter * 1000, 10_000) : 30_000;
      anilistCooldownUntil = Date.now() + waitMs;
      return null;
    }
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: T };
    return json.data ?? null;
  } catch {
    return null;
  }
}

const ANILIST_MEDIA_SEARCH_QUERY = `
query ($search: String) {
  Page(perPage: 8) {
    media(search: $search, type: MANGA, sort: SEARCH_MATCH) {
      id
      idMal
      format
      popularity
      title { romaji english }
      synonyms
    }
  }
}`;

// Fetch top 100 characters + descriptions + favourites + tags in ONE single GraphQL request!
const ANILIST_MEDIA_ROSTER_QUERY = `
query ($id: Int) {
  Media(id: $id, type: MANGA) {
    id
    idMal
    tags { name rank isMediaSpoiler }
    c1: characters(page: 1, perPage: 25, sort: [ROLE, FAVOURITES_DESC]) {
      nodes {
        name { full alternative alternativeSpoiler }
        description(asHtml: false)
        favourites
        image { large medium }
      }
    }
    c2: characters(page: 2, perPage: 25, sort: [ROLE, FAVOURITES_DESC]) {
      nodes {
        name { full alternative alternativeSpoiler }
        description(asHtml: false)
        favourites
        image { large medium }
      }
    }
    c3: characters(page: 3, perPage: 25, sort: [ROLE, FAVOURITES_DESC]) {
      nodes {
        name { full alternative alternativeSpoiler }
        description(asHtml: false)
        favourites
        image { large medium }
      }
    }
    c4: characters(page: 4, perPage: 25, sort: [ROLE, FAVOURITES_DESC]) {
      nodes {
        name { full alternative alternativeSpoiler }
        description(asHtml: false)
        favourites
        image { large medium }
      }
    }
  }
}`;

const ANILIST_CHAR_SEARCH_QUERY = `
query ($search: String) {
  Page(perPage: 12) {
    characters(search: $search) {
      name { full alternative alternativeSpoiler }
      description(asHtml: false)
      favourites
      image { large medium }
      media(type: MANGA, perPage: 25) {
        nodes {
          id
          idMal
          type
          title { romaji english }
        }
      }
    }
  }
}`;

interface AniListMediaCandidate {
  id?: number;
  idMal?: number;
  format?: string;
  popularity?: number;
  tags?: Array<{ name?: string; rank?: number; isMediaSpoiler?: boolean }>;
  title?: { romaji?: string; english?: string };
  synonyms?: string[];
  characters?: { nodes?: AniListCharNode[] };
  c1?: { nodes?: AniListCharNode[] };
  c2?: { nodes?: AniListCharNode[] };
  c3?: { nodes?: AniListCharNode[] };
  c4?: { nodes?: AniListCharNode[] };
}

function scoreTitleMatch(normSeries: string, candidate: string | undefined): number {
  if (!candidate) return 0;
  const normCand = normalizeName(candidate);
  if (!normCand) return 0;
  if (normCand === normSeries) return 100;
  if (normSeries.length >= 3 && normCand.length >= 3) {
    const sTokens = normSeries.split(' ').filter((t) => t.length >= 2);
    const cTokens = normCand.split(' ').filter((t) => t.length >= 2);
    if (sTokens.length > 0 && cTokens.length > 0) {
      const overlap = sTokens.filter((t) => cTokens.includes(t)).length;
      const ratio = overlap / Math.max(sTokens.length, cTokens.length);
      if (ratio >= 0.55) return Math.round(50 + ratio * 35);
    }
    const minLen = Math.min(normSeries.length, normCand.length);
    const maxLen = Math.max(normSeries.length, normCand.length);
    if (minLen / maxLen >= 0.45 && (normCand.includes(normSeries) || normSeries.includes(normCand))) {
      return 65;
    }
  }
  return 0;
}

function titleMatchesCandidate(normSeries: string, candidate: string | undefined): boolean {
  return scoreTitleMatch(normSeries, candidate) > 0;
}

function scoreMediaCandidate(m: AniListMediaCandidate, seriesTitle: string): number {
  const normSeries = normalizeName(cleanSeriesSearchTitle(seriesTitle));
  if (!normSeries) return 0;
  let score = Math.max(
    scoreTitleMatch(normSeries, m.title?.romaji),
    scoreTitleMatch(normSeries, m.title?.english)
  );
  for (const syn of m.synonyms ?? []) {
    const synScore = scoreTitleMatch(normSeries, syn);
    if (synScore > 0) score = Math.max(score, Math.max(45, synScore - 6));
  }
  if (score === 0) return 0;
  if (m.format === 'MANGA') score += 8;
  else if (m.format && m.format !== 'NOVEL' && m.format !== 'ONE_SHOT') score += 4;
  else if (m.format === 'ONE_SHOT') score -= 4;
  else if (m.format === 'NOVEL') score -= 8;
  if (typeof m.popularity === 'number' && m.popularity > 0) {
    score += Math.min(4, Math.log10(m.popularity + 1) * 0.7);
  }
  return score;
}

export async function fetchSeriesRosterFromAniList(seriesTitle: string): Promise<{
  anilistMediaId: number | null;
  malId: number | null;
  hasTimeskipTag: boolean;
  roster: RosterEntry[];
  ok: boolean;
}> {
  const cleanTitle = cleanSeriesSearchTitle(seriesTitle);
  if (!cleanTitle || cleanTitle.toLowerCase() === 'unknown series') {
    return { anilistMediaId: null, malId: null, hasTimeskipTag: false, roster: [], ok: true };
  }

  const searchTerms = [cleanTitle];
  const shortTitle = cleanTitle.split(/[:–—|(]/)[0]?.trim();
  if (shortTitle && shortTitle.length >= 3 && shortTitle.toLowerCase() !== cleanTitle.toLowerCase()) {
    searchTerms.push(shortTitle);
  }

  let media: AniListMediaCandidate | undefined;
  let gotResponse = false;

  for (const term of searchTerms) {
    const data = await queryAniList<{
      Page?: { media?: AniListMediaCandidate[] };
      Media?: AniListMediaCandidate;
    }>(ANILIST_MEDIA_SEARCH_QUERY, { search: term }, ANILIST_ROSTER_TIMEOUT_MS);

    if (!data) continue;
    gotResponse = true;
    const candidates = data.Page?.media ?? (data.Media ? [data.Media] : []);
    if (candidates.length === 0) continue;

    const hasTitles = candidates.some((c) => c.title?.romaji || c.title?.english || (c.synonyms?.length ?? 0) > 0);
    if (!hasTitles) {
      media = candidates[0];
    } else {
      let bestScore = 0;
      for (const c of candidates) {
        const s = scoreMediaCandidate(c, term);
        if (s > bestScore) {
          bestScore = s;
          media = c;
        }
      }
    }
    if (media) break;
  }

  if (!gotResponse) return { anilistMediaId: null, malId: null, hasTimeskipTag: false, roster: [], ok: false };
  if (!media) return { anilistMediaId: null, malId: null, hasTimeskipTag: false, roster: [], ok: true };

  let rawNodes = [
    ...(media.c1?.nodes ?? []),
    ...(media.c2?.nodes ?? []),
    ...(media.c3?.nodes ?? []),
    ...(media.c4?.nodes ?? []),
    ...(media.characters?.nodes ?? []),
  ];
  let tags = media.tags ?? [];

  if (rawNodes.length === 0 && typeof media.id === 'number') {
    const detail = await queryAniList<{ Media?: AniListMediaCandidate }>(
      ANILIST_MEDIA_ROSTER_QUERY,
      { id: media.id },
      ANILIST_ROSTER_TIMEOUT_MS
    );
    if (detail?.Media) {
      rawNodes = [
        ...(detail.Media.c1?.nodes ?? []),
        ...(detail.Media.c2?.nodes ?? []),
        ...(detail.Media.c3?.nodes ?? []),
        ...(detail.Media.c4?.nodes ?? []),
        ...(detail.Media.characters?.nodes ?? []),
      ];
      tags = detail.Media.tags ?? tags;
    }
  }

  const hasTimeskipTag = tags.some((t) => /time\s*skip|age\s*progression/i.test(t.name ?? ''));
  const seen = new Set<string>();
  const roster: RosterEntry[] = [];
  for (const node of rawNodes) {
    const entry = nodeToRosterEntry(node);
    if (!entry) continue;
    const key = normalizeMatchName(entry.name);
    if (seen.has(key)) continue;
    seen.add(key);
    roster.push(entry);
  }

  return {
    anilistMediaId: typeof media.id === 'number' ? media.id : null,
    malId: typeof media.idMal === 'number' ? media.idMal : null,
    hasTimeskipTag,
    roster,
    ok: true,
  };
}

export async function ensureSeriesRoster(
  db: IDBDatabase,
  seriesId: string,
  seriesTitle: string,
  forceRefresh = false
): Promise<SeriesRosterRecord | null> {
  if (!seriesId || !seriesTitle || seriesTitle === 'Unknown Series') return null;

  const maps = getFlights(db);
  const cached = await getSeriesRoster(db, seriesId);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < ROSTER_TTL_MS && cached.roster.length > 0) {
    return cached;
  }

  if (!forceRefresh) {
    const negAt = maps.negativeMisses.get(seriesId);
    if (negAt && Date.now() - negAt < NEGATIVE_ROSTER_TTL_MS) {
      return cached ?? null;
    }
    const pending = maps.rosters.get(seriesId);
    if (pending) return pending;
  } else {
    maps.negativeMisses.delete(seriesId);
  }

  const gen = getSeriesGeneration(seriesId);
  const task = (async () => {
    const fetched = await fetchSeriesRosterFromAniList(seriesTitle);
    if (gen !== getSeriesGeneration(seriesId)) return cached ?? null;
    const rec: SeriesRosterRecord = {
      seriesId,
      anilistMediaId: fetched.anilistMediaId,
      malId: fetched.malId,
      hasTimeskipTag: fetched.hasTimeskipTag,
      roster: fetched.roster,
      fetchedAt: Date.now(),
    };
    if (rec.roster.length > 0 || rec.anilistMediaId !== null) {
      maps.negativeMisses.delete(seriesId);
      await putSeriesRoster(db, rec);
      return rec;
    }
    if (fetched.ok) {
      maps.negativeMisses.set(seriesId, Date.now());
    }
    return cached ?? null;
  })().finally(() => {
    maps.rosters.delete(seriesId);
  });

  maps.rosters.set(seriesId, task);
  return task;
}

async function resizePortraitWebp(blob: Blob): Promise<Blob> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
    return blob;
  }
  try {
    const bmp = await createImageBitmap(blob);
    try {
      const targetW = 192;
      const targetH = 240;
      const targetAspect = targetW / targetH;
      const srcAspect = bmp.width / Math.max(1, bmp.height);
      let sx = 0;
      let sy = 0;
      let sw = bmp.width;
      let sh = bmp.height;
      if (srcAspect > targetAspect) {
        sw = Math.round(bmp.height * targetAspect);
        sx = Math.round((bmp.width - sw) / 2);
      } else {
        sh = Math.round(bmp.width / targetAspect);
        sy = Math.round((bmp.height - sh) * 0.15);
      }
      const canvas = new OffscreenCanvas(targetW, targetH);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, targetW, targetH);
      const webp = await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 });
      return webp.size >= 150 ? webp : blob;
    } finally {
      bmp.close();
    }
  } catch {
    return blob;
  }
}

async function downloadPortraitBlob(url: string): Promise<Blob | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(PORTRAIT_DOWNLOAD_TIMEOUT_MS) });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    if (contentType && !contentType.startsWith('image/')) return null;
    const blob = await res.blob();
    if (blob.size < 200) return null;
    return await resizePortraitWebp(blob);
  } catch {
    return null;
  }
}

export async function getOrDownloadPortrait(
  db: IDBDatabase,
  seriesId: string,
  url: string
): Promise<{ blob: Blob; dataUrl: string } | null> {
  if (isPlaceholderPortraitUrl(url)) return null;
  const cached = await getCachedPortrait(db, url);
  if (cached) return { blob: cached.blob, dataUrl: cached.dataUrl };

  const downloads = getFlights(db).downloads;
  const pending = downloads.get(url);
  if (pending) return pending;

  const task = (async () => {
    const blob = await downloadPortraitBlob(url);
    if (!blob) return null;
    const dataUrl = await blobToDataUrl(blob);
    await putCachedPortrait(db, seriesId, url, blob, dataUrl).catch(() => {});
    return { blob, dataUrl };
  })().finally(() => {
    downloads.delete(url);
  });

  downloads.set(url, task);
  return task;
}

async function prewarmTopPortraits(db: IDBDatabase, seriesId: string, roster: RosterEntry[]): Promise<void> {
  const gen = getSeriesGeneration(seriesId);
  const allUrls = Array.from(
    new Set(
      roster
        .filter((e) => !isPlaceholderPortraitUrl(e.imageUrl))
        .slice(0, PREWARM_PORTRAIT_LIMIT)
        .map((e) => e.imageUrl)
    )
  );
  if (allUrls.length === 0) return;

  const runBatch = async (urls: string[], concurrency: number) => {
    let cursor = 0;
    const worker = async () => {
      while (cursor < urls.length) {
        if (gen !== getSeriesGeneration(seriesId)) return;
        const url = urls[cursor++];
        await getOrDownloadPortrait(db, seriesId, url).catch(() => null);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, () => worker()));
  };

  await runBatch(allUrls.slice(0, PREWARM_PRIORITY_LIMIT), PREWARM_CONCURRENCY);
  if (allUrls.length > PREWARM_PRIORITY_LIMIT && gen === getSeriesGeneration(seriesId)) {
    await runBatch(allUrls.slice(PREWARM_PRIORITY_LIMIT), 2);
  }
}

export async function prewarmSeriesRoster(
  db: IDBDatabase,
  seriesId: string,
  seriesTitle: string,
  forceRefresh = false
): Promise<SeriesRosterRecord | null> {
  const rec = await ensureSeriesRoster(db, seriesId, seriesTitle, forceRefresh).catch(() => null);
  if (rec && rec.roster.length > 0) {
    void prewarmTopPortraits(db, seriesId, rec.roster).catch(() => {});
  }
  return rec;
}

function mediaMatchesSeries(
  nodes: NonNullable<NonNullable<AniListCharNode['media']>['nodes']>,
  anilistMediaId: number | null,
  malId: number | null,
  seriesTitle: string
): boolean {
  const normSeries = normalizeName(cleanSeriesSearchTitle(seriesTitle));
  for (const m of nodes) {
    if (anilistMediaId !== null && m.id === anilistMediaId) return true;
    if (malId !== null && m.idMal === malId) return true;
    if (normSeries.length >= 3) {
      if (titleMatchesCandidate(normSeries, m.title?.romaji) || titleMatchesCandidate(normSeries, m.title?.english)) {
        return true;
      }
    }
  }
  return false;
}

async function searchAniListCharacterInSeries(
  queryNames: string[],
  anilistMediaId: number | null,
  malId: number | null,
  seriesTitle: string
): Promise<RosterEntry | null> {
  const terms = Array.from(
    new Set(queryNames.map((q) => stripHonorifics(q).trim()).filter((q) => q.length >= 2))
  ).slice(0, 2);
  if (terms.length === 0) return null;

  const responses = await Promise.all(
    terms.map((searchTerm) =>
      queryAniList<{ Page?: { characters?: AniListCharNode[] } }>(
        ANILIST_CHAR_SEARCH_QUERY,
        { search: searchTerm },
        ANILIST_CHAR_TIMEOUT_MS
      )
    )
  );

  const scoped: RosterEntry[] = [];
  for (const data of responses) {
    for (const node of data?.Page?.characters ?? []) {
      const mediaNodes = node.media?.nodes ?? [];
      if (!mediaMatchesSeries(mediaNodes, anilistMediaId, malId, seriesTitle)) continue;
      const entry = nodeToRosterEntry(node);
      if (entry) scoped.push(entry);
    }
  }

  const detail = matchRosterCharacterDetailed(queryNames, scoped, { allowPlaceholder: true });
  if (!detail || detail.hitSpoilerAlt) return null;
  return detail.entry;
}

async function fetchJikanFallbackPortrait(
  seriesTitle: string,
  malId: number | null,
  queryNames: string[]
): Promise<{ matched: RosterEntry | null; malId: number | null; roster: RosterEntry[] }> {
  if (Date.now() < jikanCooldownUntil) {
    return { matched: null, malId, roster: [] };
  }
  const recordJikan429 = (res: Response) => {
    const retryAfter = Number.parseFloat(res.headers.get('Retry-After') ?? '');
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.max(retryAfter * 1000, 10_000) : 15_000;
    jikanCooldownUntil = Date.now() + waitMs;
  };
  const deadline = Date.now() + JIKAN_TOTAL_TIMEOUT_MS;
  const remainingMs = () => deadline - Date.now();

  try {
    let targetMalId = malId;
    if (!targetMalId) {
      const clean = cleanSeriesSearchTitle(seriesTitle);
      const normSeries = normalizeName(clean);
      const budget = remainingMs();
      if (!clean || !normSeries || budget < 200) return { matched: null, malId: null, roster: [] };
      const searchRes = await fetch(`${JIKAN_BASE}/manga?q=${encodeURIComponent(clean)}&limit=5`, {
        signal: AbortSignal.timeout(budget),
      });
      if (searchRes.status === 429) {
        recordJikan429(searchRes);
        return { matched: null, malId: null, roster: [] };
      }
      if (!searchRes.ok) return { matched: null, malId: null, roster: [] };
      const searchJson = (await searchRes.json()) as {
        data?: Array<{
          mal_id?: number;
          title?: string;
          title_english?: string;
          title_synonyms?: string[];
        }>;
      };
      let bestId: number | null = null;
      let bestScore = 0;
      for (const item of searchJson.data ?? []) {
        if (typeof item.mal_id !== 'number') continue;
        let s = Math.max(scoreTitleMatch(normSeries, item.title), scoreTitleMatch(normSeries, item.title_english));
        for (const syn of item.title_synonyms ?? []) {
          s = Math.max(s, scoreTitleMatch(normSeries, syn));
        }
        if (s > bestScore) {
          bestScore = s;
          bestId = item.mal_id;
        }
      }
      targetMalId = bestId;
    }
    if (!targetMalId) return { matched: null, malId: null, roster: [] };

    const charsBudget = remainingMs();
    if (charsBudget < 200) return { matched: null, malId: targetMalId, roster: [] };

    const charsRes = await fetch(`${JIKAN_BASE}/manga/${targetMalId}/characters`, {
      signal: AbortSignal.timeout(charsBudget),
    });
    if (charsRes.status === 429) {
      recordJikan429(charsRes);
      return { matched: null, malId: targetMalId, roster: [] };
    }
    if (!charsRes.ok) return { matched: null, malId: targetMalId, roster: [] };
    const charsJson = (await charsRes.json()) as {
      data?: Array<{
        character?: {
          mal_id?: number;
          name?: string;
          images?: { webp?: { image_url?: string }; jpg?: { image_url?: string } };
        };
      }>;
    };

    const seen = new Set<string>();
    const roster: RosterEntry[] = [];
    const malIdByKey = new Map<string, number>();
    for (const item of charsJson.data ?? []) {
      const name = item.character?.name ? flipMalName(item.character.name) : '';
      const imageUrl = item.character?.images?.webp?.image_url || item.character?.images?.jpg?.image_url || '';
      if (!name) continue;
      const key = normalizeMatchName(name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      if (typeof item.character?.mal_id === 'number') {
        malIdByKey.set(key, item.character.mal_id);
      }
      roster.push({
        name,
        alternatives: [],
        imageUrl: isPlaceholderPortraitUrl(imageUrl) ? '' : imageUrl,
        source: 'MAL',
      });
    }
    const matchedDetail = matchRosterCharacterDetailed(queryNames, roster, { allowPlaceholder: true });
    let matched = matchedDetail && !matchedDetail.hitSpoilerAlt ? matchedDetail.entry : null;
    if (matched && !matched.description) {
      const charMalId = malIdByKey.get(normalizeMatchName(matched.name));
      const aboutBudget = remainingMs();
      if (charMalId && aboutBudget >= 400 && Date.now() >= jikanCooldownUntil) {
        try {
          const charRes = await fetch(`${JIKAN_BASE}/characters/${charMalId}`, {
            signal: AbortSignal.timeout(aboutBudget),
          });
          if (charRes.status === 429) {
            recordJikan429(charRes);
          } else if (charRes.ok) {
            const charJson = (await charRes.json()) as { data?: { about?: string | null } };
            const desc = cleanReferenceBio(charJson.data?.about);
            if (desc) {
              matched = { ...matched, description: desc };
              const idx = roster.findIndex((r) => normalizeMatchName(r.name) === normalizeMatchName(matched!.name));
              if (idx >= 0) roster[idx] = matched;
            }
          }
        } catch {
          // ignore optional bio fetch timeout
        }
      }
    }
    return {
      matched,
      malId: targetMalId,
      roster,
    };
  } catch {
    return { matched: null, malId: null, roster: [] };
  }
}

export interface FetchedPortrait {
  blob: Blob;
  dataUrl: string;
  url: string;
  source: 'AniList' | 'MAL';
  matchedName: string;
}

export interface PortraitLookupDetail {
  portrait: FetchedPortrait | null;
  matchedEntry: RosterEntry | null;
  matchedName: string | null;
  referenceBio: string;
  alternateMatches: string[];
  portraitBlockedReason?: 'spoiler_alias';
}

function mergeRosterEntries(existing: RosterEntry[], additions: RosterEntry[]): RosterEntry[] {
  const idxByKey = new Map<string, number>();
  const merged = [...existing];
  for (let i = 0; i < merged.length; i++) {
    const key = normalizeMatchName(merged[i].name);
    if (key) idxByKey.set(key, i);
  }
  for (const entry of additions) {
    const key = normalizeMatchName(entry.name);
    if (!key) continue;
    const prevIdx = idxByKey.get(key);
    if (prevIdx !== undefined) {
      const prev = merged[prevIdx];
      const nextImage = prev.imageUrl || entry.imageUrl;
      const nextDesc = prev.description || entry.description;
      if (nextImage !== prev.imageUrl || nextDesc !== prev.description) {
        merged[prevIdx] = {
          ...prev,
          imageUrl: nextImage,
          ...(nextDesc ? { description: nextDesc } : {}),
        };
      }
      continue;
    }
    idxByKey.set(key, merged.length);
    merged.push(entry);
  }
  return merged;
}

export function isPortraitEligible(detail: RosterMatchDetail): { eligible: boolean; reason?: 'spoiler_alias' } {
  // Block ONLY explicit AniList spoiler aliases (secret identities like Tobi -> Obito).
  // Normal nicknames & scanlator romanizations (matchVia === 'alt') ARE eligible so portraits reliably appear!
  if (detail.hitSpoilerAlt) return { eligible: false, reason: 'spoiler_alias' };
  return { eligible: true };
}

export async function lookupCharacterPortraitDetailed(
  db: IDBDatabase,
  seriesId: string,
  seriesTitle: string,
  queryNames: string[]
): Promise<PortraitLookupDetail> {
  const cleanQueries = queryNames.map((q) => q.trim()).filter((q) => q.length >= 2);
  if (cleanQueries.length === 0) {
    return { portrait: null, matchedEntry: null, matchedName: null, referenceBio: '', alternateMatches: [] };
  }

  const rosterRec = await ensureSeriesRoster(db, seriesId, seriesTitle);
  let detail: RosterMatchDetail | null = rosterRec
    ? matchRosterCharacterDetailed(cleanQueries, rosterRec.roster, { allowPlaceholder: true })
    : null;

  if (!detail || !detail.entry.imageUrl) {
    const prevDetail = detail;
    const matched = await searchAniListCharacterInSeries(
      cleanQueries,
      rosterRec?.anilistMediaId ?? null,
      rosterRec?.malId ?? null,
      seriesTitle
    );
    if (matched) {
      const enriched: RosterEntry = {
        ...matched,
        imageUrl: matched.imageUrl || prevDetail?.entry.imageUrl || '',
        description: matched.description || prevDetail?.entry.description,
      };
      if (rosterRec) {
        const nextRoster = mergeRosterEntries(rosterRec.roster, [enriched]);
        void putSeriesRoster(db, { ...rosterRec, roster: nextRoster }).catch(() => {});
      }
      const nextDetail = matchRosterCharacterDetailed(cleanQueries, [enriched], { allowPlaceholder: true });
      if (nextDetail) {
        detail =
          prevDetail && normalizeMatchName(prevDetail.entry.name) === normalizeMatchName(enriched.name)
            ? { ...nextDetail, tied: prevDetail.tied, alternateMatches: prevDetail.alternateMatches }
            : nextDetail;
      }
    }
  }

  if (!detail || !detail.entry.imageUrl) {
    const prevDetail = detail;
    const jikan = await fetchJikanFallbackPortrait(seriesTitle, rosterRec?.malId ?? null, cleanQueries);
    if (jikan.roster.length > 0) {
      const baseRoster = rosterRec?.roster ?? [];
      const merged = mergeRosterEntries(baseRoster, jikan.roster);
      void putSeriesRoster(db, {
        seriesId,
        anilistMediaId: rosterRec?.anilistMediaId ?? null,
        malId: rosterRec?.malId ?? jikan.malId,
        hasTimeskipTag: rosterRec?.hasTimeskipTag,
        roster: merged,
        fetchedAt: Date.now(),
      }).catch(() => {});
    }
    if (jikan.matched) {
      const enriched: RosterEntry = {
        ...jikan.matched,
        description: jikan.matched.description || prevDetail?.entry.description,
      };
      const nextDetail = matchRosterCharacterDetailed(cleanQueries, [enriched], { allowPlaceholder: true });
      if (nextDetail) {
        detail =
          prevDetail && normalizeMatchName(prevDetail.entry.name) === normalizeMatchName(enriched.name)
            ? { ...nextDetail, tied: prevDetail.tied, alternateMatches: prevDetail.alternateMatches }
            : nextDetail;
      }
    }
  }

  if (!detail) {
    return { portrait: null, matchedEntry: null, matchedName: null, referenceBio: '', alternateMatches: [] };
  }

  const alternateMatches = detail.alternateMatches.map((e) => e.name);
  const eligibility = isPortraitEligible(detail);
  if (!eligibility.eligible) {
    return {
      portrait: null,
      matchedEntry: detail.entry,
      matchedName: detail.entry.name,
      referenceBio: detail.entry.description ?? '',
      alternateMatches,
      portraitBlockedReason: eligibility.reason,
    };
  }

  const downloaded = detail.entry.imageUrl
    ? await getOrDownloadPortrait(db, seriesId, detail.entry.imageUrl)
    : null;

  return {
    portrait: downloaded
      ? {
          blob: downloaded.blob,
          dataUrl: downloaded.dataUrl,
          url: detail.entry.imageUrl,
          source: detail.entry.source,
          matchedName: detail.entry.name,
        }
      : null,
    matchedEntry: detail.entry,
    matchedName: detail.entry.name,
    referenceBio: detail.entry.description ?? '',
    alternateMatches,
  };
}
