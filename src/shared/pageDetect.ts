import { normalizeSeriesKey } from './spot';

export interface DetectedPage {
  seriesId: string;
  seriesTitle: string;
  ch: number;
  chapterUnknown?: boolean;
  site: 'comix.to' | 'mangadex.org' | 'atsu.moe' | 'generic';
}

const CHAPTER_PATTERNS = [
  /\b(?:chapter|ch\.?)\s*(\d+(?:\.\d+)?)\b/i,
  /\bep(?:isode)?\.?\s*(\d+(?:\.\d+)?)\b/i,
  /#(\d+(?:\.\d+)?)\b/,
];

const ORDINAL_RE = /^\d+(?:st|nd|rd|th)$/i;

function isRandomSlugId(token: string): boolean {
  if (token.length < 3 || token.length > 8) return false;
  if (!/^[a-z0-9]+$/i.test(token)) return false;
  if (ORDINAL_RE.test(token)) return false;
  // Require both a letter and a digit so pure numbers like "100" ("mob-psycho-100") are preserved
  return /[a-z]/i.test(token) && /\d/.test(token);
}

function slugToTitle(slug: string): string {
  const parts = slug.split(/[-_]+/).filter(Boolean);
  if (parts.length > 1 && isRandomSlugId(parts[0])) {
    parts.shift();
  }
  if (parts.length > 1 && isRandomSlugId(parts[parts.length - 1])) {
    parts.pop();
  }
  return parts
    .join(' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function extractChapterFromText(text: string): number | null {
  for (const re of CHAPTER_PATTERNS) {
    const m = text.match(re);
    if (m) {
      const val = Number.parseFloat(m[1]);
      if (Number.isFinite(val)) return val;
    }
  }
  return null;
}

const BARE_SITE_RE = /^(?:comix(?:\.to)?|mangadex|atsu(?:\.moe)?|atsumaru|read\s+manga(?:\s+online)?|manga\s+online|home)$/i;

function cleanTitle(raw: string): string {
  const cleaned = raw
    .replace(/\s*[-–—|:]\s*(comix(?:\.to)?|mangadex|atsu(?:\.moe)?|atsumaru|read\s+.*online).*$/i, '')
    // Handle chapter-first titles like "Chapter 12 - Jujutsu Kaisen" or "Ch. 120 - Frieren"
    .replace(/^(?:vol(?:ume)?\.?\s*\d+(?:\.\d+)?\s+)?(?:chapter|ch\.?|ep(?:isode)?\.?)\s*\d+(?:\.\d+)?\s*(?:\([^)]*\)\s*)?[-–—|:]\s*/i, '')
    // Handle chapter-last titles like "Jujutsu Kaisen - Ch. 120", "Vol. 5 Chapter 42", or "Solo Leveling Ep. 45"
    .replace(/(?:\s*[-–—|:]\s*)?(?:\bvol(?:ume)?\.?\s*\d+(?:\.\d+)?\s+)?\b(?:chapter|ch\.?|ep(?:isode)?\.?)\s*\d+(?:\.\d+)?.*$/i, '')
    .replace(/^read\s+(?=\S)/i, '')
    .replace(/\s*\(\d+\)\s*$/, '')
    .replace(/\s*[-–—|:]+\s*$/, '')
    .trim();
  return BARE_SITE_RE.test(cleaned) ? '' : cleaned;
}

export function detectReaderPage(
  urlStr: string,
  docTitle: string,
  ogTitle?: string,
  domHeading?: string
): DetectedPage | null {
  let url: URL;
  try {
    url = new URL(urlStr);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const path = url.pathname;
  const docClean = cleanTitle(docTitle || '');
  const ogClean = ogTitle ? cleanTitle(ogTitle) : '';
  const headingClean = domHeading ? cleanTitle(domHeading) : '';
  const titleForChapter = (docTitle || ogTitle || '').trim();

  if (host === 'comix.to' || host.endsWith('.comix.to')) {
    // Examples: /title/jujutsu-kaisen-abc12/12345-chapter-12.5 or /title/60y8-jujutsu-kaisen/12345-chapter-11
    const chMatch =
      path.match(/chapter[-_]?(\d+(?:\.\d+)?)/i) ??
      titleForChapter.match(/\b(?:chapter|ch\.?)\s*(\d+(?:\.\d+)?)\b/i) ??
      (ogTitle ? ogTitle.match(/\b(?:chapter|ch\.?)\s*(\d+(?:\.\d+)?)\b/i) : null);
    if (!chMatch) return null;
    const ch = Number.parseFloat(chMatch[1]);
    if (!Number.isFinite(ch)) return null;

    const slugMatch = path.match(/\/(?:title|manga|comic)\/([^/]+)/i);
    const seriesTitle =
      docClean ||
      headingClean ||
      ogClean ||
      (slugMatch ? slugToTitle(slugMatch[1]) : '') ||
      'Unknown Series';
    return {
      seriesId: normalizeSeriesKey(seriesTitle),
      seriesTitle,
      ch,
      site: 'comix.to',
    };
  }

  if (host === 'mangadex.org' || host.endsWith('.mangadex.org')) {
    if (!/\/chapter\//i.test(path)) return null;
    const ch = extractChapterFromText(docTitle || '') ?? (ogTitle ? extractChapterFromText(ogTitle) : null);
    const seriesTitle = docClean || headingClean || ogClean || 'Unknown Series';
    return {
      seriesId: normalizeSeriesKey(seriesTitle),
      seriesTitle,
      ch: ch ?? 0,
      ...(ch === null ? { chapterUnknown: true } : {}),
      site: 'mangadex.org',
    };
  }

  if (host === 'atsu.moe' || host.endsWith('.atsu.moe')) {
    if (!/\/read\/[^/]+\/[^/]+/i.test(path)) return null;
    const ch =
      extractChapterFromText(docTitle || '') ??
      (ogTitle ? extractChapterFromText(ogTitle) : null) ??
      extractChapterFromText(path);
    const seriesTitle = docClean || headingClean || ogClean || 'Unknown Series';
    return {
      seriesId: normalizeSeriesKey(seriesTitle),
      seriesTitle,
      ch: ch ?? 0,
      ...(ch === null ? { chapterUnknown: true } : {}),
      site: 'atsu.moe',
    };
  }

  // Generic manga reader fallback
  const ch =
    extractChapterFromText(path) ??
    extractChapterFromText(docTitle || '') ??
    (ogTitle ? extractChapterFromText(ogTitle) : null);
  if (ch === null) return null;
  const seriesTitle = docClean || headingClean || ogClean || 'Unknown Series';
  return {
    seriesId: normalizeSeriesKey(seriesTitle),
    seriesTitle,
    ch,
    site: 'generic',
  };
}
