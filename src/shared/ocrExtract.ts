import { isAmbiguousTitle, normalizeName, stripHonorifics } from './spot';
import type { OcrBox, OcrTextItem, RosterEntry } from './types';

// Common English words that frequently appear in ALL-CAPS manga bubbles and must never be mistaken for character names
const ENGLISH_STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'while', 'where', 'why', 'how',
  'who', 'whom', 'whose', 'what', 'which', 'this', 'that', 'these', 'those', 'here', 'there', 'now',
  'just', 'only', 'even', 'still', 'also', 'too', 'very', 'much', 'more', 'most', 'less', 'least',
  'not', 'no', 'yes', 'yeah', 'yep', 'nah', 'nope', 'hey', 'oh', 'ah', 'uh', 'um', 'huh', 'heh', 'hah',
  'well', 'okay', 'ok', 'sure', 'fine', 'right', 'left', 'back', 'down', 'up', 'out', 'in', 'on', 'off',
  'to', 'of', 'for', 'from', 'with', 'without', 'by', 'at', 'as', 'into', 'onto', 'over', 'under', 'about', 'so',
  'i', 'me', 'my', 'mine', 'myself', 'you', 'your', 'yours', 'yourself', 'we', 'us', 'our', 'ours',
  'he', 'him', 'his', 'himself', 'she', 'her', 'hers', 'herself', 'it', 'its', 'itself', 'they', 'them', 'their',
  'am', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'done',
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must', 'dont', 'doesnt', 'didnt',
  'cant', 'couldnt', 'wont', 'wouldnt', 'isnt', 'arent', 'wasnt', 'werent', 'im', 'youre', 'hes', 'shes',
  'were', 'theyre', 'ive', 'youve', 'weve', 'theyve', 'ill', 'youll', 'hell', 'shell', 'well', 'theyll',
  'get', 'got', 'go', 'going', 'gone', 'went', 'come', 'came', 'coming', 'make', 'made', 'take', 'took',
  'give', 'gave', 'keep', 'kept', 'let', 'put', 'see', 'saw', 'seen', 'look', 'looks', 'looking', 'watch',
  'know', 'knew', 'known', 'think', 'thought', 'want', 'wanted', 'need', 'needed', 'like', 'love', 'hate',
  'say', 'said', 'tell', 'told', 'ask', 'asked', 'talk', 'speak', 'call', 'called', 'hear', 'heard',
  'wait', 'stop', 'run', 'stay', 'leave', 'left', 'kill', 'die', 'dead', 'live', 'alive', 'save', 'help',
  'fight', 'win', 'lose', 'lost', 'find', 'found', 'try', 'tried', 'use', 'used', 'work', 'play', 'feel',
  'felt', 'mean', 'meant', 'seem', 'turn', 'move', 'hold', 'held', 'stand', 'stood', 'sit', 'sat', 'eat',
  'all', 'any', 'some', 'many', 'few', 'each', 'every', 'both', 'either', 'neither', 'other', 'another',
  'one', 'two', 'three', 'four', 'five', 'first', 'second', 'third', 'last', 'next', 'new', 'old',
  'good', 'bad', 'great', 'big', 'small', 'little', 'long', 'short', 'high', 'low', 'hard', 'easy',
  'fast', 'slow', 'real', 'true', 'fake', 'same', 'different', 'own', 'whole', 'full', 'empty', 'alone',
  'something', 'nothing', 'anything', 'everything', 'someone', 'anyone', 'everyone', 'nobody', 'people',
  'person', 'thing', 'things', 'time', 'times', 'day', 'days', 'night', 'year', 'years', 'way', 'place',
  'world', 'life', 'death', 'head', 'face', 'eye', 'eyes', 'hand', 'hands', 'body', 'heart', 'blood',
  'power', 'strength', 'name', 'word', 'words', 'voice', 'mind', 'soul', 'side', 'end', 'part', 'kind',
  'sort', 'lot', 'bit', 'because', 'since', 'until', 'before', 'after', 'though', 'although', 'unless',
  'really', 'actually', 'maybe', 'probably', 'never', 'always', 'ever', 'already', 'again', 'once', 'twice',
  'sorry', 'please', 'thanks', 'thank', 'damn', 'hell', 'shit', 'fuck', 'bastard', 'idiot', 'fool',
  'shut', 'enough', 'quiet', 'careful', 'hurry', 'ready', 'gone', 'away', 'home', 'school', 'room', 'door',
]);

export function pointToBoxDistance(px: number, py: number, box: OcrBox): number {
  const dx = Math.max(box.x - px, 0, px - (box.x + box.width));
  const dy = Math.max(box.y - py, 0, py - (box.y + box.height));
  return Math.hypot(dx, dy);
}

function foldRoman(s: string): string {
  return s
    .replace(/ou/g, 'o')
    .replace(/oo/g, 'o')
    .replace(/uu/g, 'u')
    .replace(/ii/g, 'i')
    .replace(/c(?=[aou])/g, 'k');
}

function editDistance1(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let diffs = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      diffs++;
      if (diffs > 1) return false;
      if (a.length > b.length) i++;
      else if (b.length > a.length) j++;
      else {
        // Check adjacent transposition
        if (i + 1 < a.length && a[i] === b[j + 1] && a[i + 1] === b[j]) {
          i += 2;
          j += 2;
        } else {
          i++;
          j++;
        }
      }
    }
  }
  return diffs + (a.length - i) + (b.length - j) <= 1;
}

function editDistanceAtMost(a: string, b: string, maxDist: number): boolean {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return false;
  if (maxDist === 1) return editDistance1(a, b);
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
    if (rowMin > maxDist) return false;
  }
  return dp[la][lb] <= maxDist;
}

function repairOcrDigits(tok: string): string[] {
  if (!/[015]/.test(tok)) return [tok];
  return Array.from(
    new Set([
      tok,
      tok.replace(/0/g, 'o').replace(/1/g, 'i').replace(/5/g, 's'),
      tok.replace(/0/g, 'o').replace(/1/g, 'l').replace(/5/g, 's'),
    ])
  );
}

function repairCursorWord(raw: string): string {
  if (!/[015]/.test(raw) || !/[A-Za-z]/.test(raw)) return raw;
  return raw.replace(/0/g, 'O').replace(/1/g, 'I').replace(/5/g, 'S');
}

interface RosterIndexItem {
  entry: RosterEntry;
  fullNorm: string;
  fullFold: string;
  tokens: string[];
  altNorms: string[];
  spoilerNorms: string[];
}

function buildRosterIndex(roster: RosterEntry[]): RosterIndexItem[] {
  return roster.map((entry) => {
    const fullNorm = normalizeName(entry.name);
    const fullFold = foldRoman(fullNorm);
    const tokens = fullFold.split(' ').filter((t) => t.length >= 2);
    const altNorms = entry.alternatives
      .map((a) => foldRoman(normalizeName(a)))
      .filter((a) => a.length >= 2);
    const spoilerNorms = (entry.alternativeSpoiler ?? [])
      .map((a) => foldRoman(normalizeName(a)))
      .filter((a) => a.length >= 2);
    return { entry, fullNorm, fullFold, tokens, altNorms, spoilerNorms };
  });
}

function matchCandidateToRoster(rawCandidate: string, index: RosterIndexItem[]): { entry: RosterEntry; score: number } | null {
  const norm = normalizeName(stripHonorifics(rawCandidate));
  if (!norm || norm.length < 2) return null;
  if (isAmbiguousTitle(norm)) return null;
  const words = norm.split(' ').filter(Boolean);
  if (words.length === 1 && ENGLISH_STOPWORDS.has(words[0])) return null;
  if (words.every((w) => ENGLISH_STOPWORDS.has(w))) return null;

  const folded = foldRoman(norm);
  const variants = words.length === 1 ? repairOcrDigits(folded) : [folded];

  let best: RosterEntry | null = null;
  let bestScore = 0;

  for (const item of index) {
    let score = 0;
    for (const v of variants) {
      if (v === item.fullFold) {
        score = Math.max(score, 100);
      } else if (item.altNorms.includes(v) || item.spoilerNorms.includes(v)) {
        score = Math.max(score, 90);
      } else if (words.length === 1 && v.length >= 2 && item.tokens.includes(v)) {
        score = Math.max(score, v.length >= 3 ? 85 : 80);
      } else if (
        words.length === 1 &&
        v.length >= 5 &&
        item.tokens.some((t, i) => i + 1 < item.tokens.length && t + item.tokens[i + 1] === v)
      ) {
        score = Math.max(score, 88);
      } else if (words.length >= 2) {
        const vToks = v.split(' ').filter((t) => t.length >= 2);
        if (vToks.length >= 2 && vToks.every((vt) => item.tokens.includes(vt))) {
          score = Math.max(score, 95);
        }
      } else if (words.length === 1 && v.length >= 4) {
        if (item.tokens.some((t) => t.length >= 4 && editDistance1(v, t))) {
          score = Math.max(score, 72);
        } else if (item.altNorms.some((a) => a.length >= 4 && editDistance1(v, a))) {
          score = Math.max(score, 68);
        } else if (v.length >= 6 && item.tokens.some((t) => t.length >= 6 && editDistanceAtMost(v, t, 2))) {
          score = Math.max(score, 62);
        }
      }
    }
    if (score > 0) {
      // Slight boost for popularity when scores tie (e.g. main cast vs minor side character)
      const popBoost = Math.min(2, Math.log10((item.entry.favourites ?? 0) + 1) * 0.4);
      const total = score + popBoost;
      if (total > bestScore) {
        bestScore = total;
        best = item.entry;
      }
    }
  }

  return best ? { entry: best, score: bestScore } : null;
}

interface PositionedToken {
  raw: string;
  clean: string;
  box: OcrBox;
  dist: number;
  verticalDist: number;
  centerDist: number;
  cx: number;
  cy: number;
  boxIdx: number;
  tokIdx: number;
}

/**
 * Strip stray non-Latin/CJK glyphs that multilingual PP-OCRv6 occasionally emits on stylized English manga fonts.
 */
export function stripNonLatinNoise(raw: string): string {
  return raw
    .replace(/[^\x20-\x7E\u00C0-\u024F'’`-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function charVisualWidth(ch: string): number {
  if (/[\s.,'’`!|:;iIl1]/.test(ch)) return 0.5;
  if (/[MWmw@%]/.test(ch)) return 1.3;
  return 1.0;
}

function tokenizeLineWithPositions(item: OcrTextItem, boxIdx: number, cursorX: number, cursorY: number): PositionedToken[] {
  const rawLine = item.text;
  if (!rawLine.trim()) return [];

  // Prefix-sum visual character widths over the raw OCR string so leading punctuation/noise doesn't shift token X spans
  const cumW = new Array<number>(rawLine.length + 1);
  cumW[0] = 0;
  for (let i = 0; i < rawLine.length; i++) {
    cumW[i + 1] = cumW[i] + charVisualWidth(rawLine[i]);
  }
  const totalW = Math.max(0.5, cumW[rawLine.length]);

  const out: PositionedToken[] = [];
  const tokenRe = /[A-Za-z0-9\u00C0-\u024F'’`-]+/g;
  let match: RegExpExecArray | null;
  let tokIdx = 0;

  while ((match = tokenRe.exec(rawLine)) !== null) {
    const raw = match[0];
    const startIdx = match.index;
    const endIdx = startIdx + raw.length;

    // Preserve trailing hyphen and 1-char wrap tails (e.g. "YOM-" + "O") for mergeHyphenatedTokens
    const leadingTrim = raw.match(/^[^A-Za-z0-9\u00C0-\u024F]+/)?.[0].length ?? 0;
    const trailingTrim = raw.match(/[^A-Za-z0-9\u00C0-\u024F'’-]+$/)?.[0].length ?? 0;
    const clean = raw
      .slice(leadingTrim, raw.length - trailingTrim)
      .replace(/['’`]s$/i, '');
    if (clean.length < 1 || !/[A-Za-z]/.test(clean)) continue;

    const spanStart = startIdx + leadingTrim;
    const spanEnd = Math.max(spanStart + 1, endIdx - trailingTrim);
    const x0 = item.box.x + (cumW[spanStart] / totalW) * item.box.width;
    const x1 = item.box.x + (cumW[spanEnd] / totalW) * item.box.width;
    const tokBox: OcrBox = {
      x: x0,
      y: item.box.y,
      width: Math.max(4, x1 - x0),
      height: item.box.height,
    };
    const cx = (x0 + x1) / 2;
    const cy = item.box.y + item.box.height / 2;
    out.push({
      raw,
      clean,
      box: tokBox,
      dist: pointToBoxDistance(cursorX, cursorY, tokBox),
      verticalDist: Math.abs(cursorY - cy),
      centerDist: Math.hypot(cursorX - cx, cursorY - cy),
      cx,
      cy,
      boxIdx,
      tokIdx: tokIdx++,
    });
  }
  return out;
}

/**
 * Rejoin narrow-bubble hyphenated line wraps (e.g. "SATO-" + "RU" -> "SATORU") before matching.
 */
function mergeHyphenatedTokens(tokens: PositionedToken[]): PositionedToken[] {
  const merged: PositionedToken[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const cur = tokens[i];
    const next = tokens[i + 1];
    if (
      next &&
      cur.boxIdx !== next.boxIdx &&
      /[A-Za-z]-$/.test(cur.clean) &&
      /^[A-Za-z]+$/.test(next.clean)
    ) {
      const closer =
        next.dist < cur.dist || (next.dist === cur.dist && next.centerDist < cur.centerDist) ? next : cur;
      merged.push({
        ...closer,
        raw: `${cur.raw}${next.raw}`,
        clean: `${cur.clean.slice(0, -1)}${next.clean}`,
        boxIdx: cur.boxIdx,
        tokIdx: cur.tokIdx,
      });
      i++; // skip consumed continuation token
    } else {
      merged.push({ ...cur, clean: cur.clean.replace(/-+$/, '') });
    }
  }
  return merged.filter((t) => t.clean.length >= 2);
}

export interface ExtractedOcrTarget {
  /** Best character name found near cursor (raw printed or roster-repaired). */
  hoveredName: string | null;
  /** Matched roster entry if one was found. */
  matchedRosterEntry: RosterEntry | null;
  /** Other roster character names mentioned in the same speech bubble. */
  otherNames: string[];
  /** Unique non-stopword words read near the cursor (for 1-click fallback chips). */
  bubbleWords: string[];
  /** Joined text of the hovered speech bubble for context. */
  bubbleText: string;
  /** Average confidence of lines in the hovered bubble. */
  confidence: number;
  /** True if we matched a known roster character (high confidence, skip cloud vision). */
  highConfidence: boolean;
}

function formatReadableName(raw: string): string {
  return raw === raw.toUpperCase()
    ? raw.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
    : raw;
}

function isCandidateNameToken(raw: string, allowShort = false): { stripped: string; norm: string } | null {
  const repaired = repairCursorWord(raw);
  const stripped = stripHonorifics(repaired);
  const norm = normalizeName(stripped);
  const minLen = allowShort ? 2 : 3;
  if (
    norm.length < minLen ||
    !/^[a-z][a-z'-]+$/.test(norm) ||
    ENGLISH_STOPWORDS.has(norm) ||
    isAmbiguousTitle(norm)
  ) {
    return null;
  }
  return { stripped, norm };
}

export function extractCursorTargetFromOcr(
  items: OcrTextItem[],
  cursorX: number,
  cursorY: number,
  roster: RosterEntry[]
): ExtractedOcrTarget {
  const valid = items.filter((it) => it.text.trim().length > 0 && it.confidence >= 0.35);
  if (valid.length === 0) {
    return { hoveredName: null, matchedRosterEntry: null, otherNames: [], bubbleWords: [], bubbleText: '', confidence: 0, highConfidence: false };
  }

  // Distance of each OCR line to cursor
  const withDist = valid.map((item, idx) => ({
    item,
    idx,
    dist: pointToBoxDistance(cursorX, cursorY, item.box),
  }));
  withDist.sort((a, b) => a.dist - b.dist);

  const nearestDist = withDist[0].dist;
  if (nearestDist > 125) {
    // Cursor is nowhere near any detected text
    return { hoveredName: null, matchedRosterEntry: null, otherNames: [], bubbleWords: [], bubbleText: '', confidence: 0, highConfidence: false };
  }

  // Cluster lines belonging to the same speech bubble (within 115px of cursor)
  const bubbleLines = withDist
    .filter((entry) => entry.dist <= Math.max(95, nearestDist + 75))
    .sort((a, b) => {
      const dy = a.item.box.y - b.item.box.y;
      return Math.abs(dy) > 10 ? dy : a.item.box.x - b.item.box.x;
    });

  const bubbleText = bubbleLines
    .map((b) => stripNonLatinNoise(b.item.text))
    .filter(Boolean)
    .join(' ')
    .replace(/([A-Za-z])-\s+([A-Za-z])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
  const avgConfidence =
    bubbleLines.reduce((acc, b) => acc + b.item.confidence, 0) / Math.max(1, bubbleLines.length);

  // Extract positioned tokens in bubble reading order, rejoining hyphenated line wraps
  const rawTokens: PositionedToken[] = [];
  for (let i = 0; i < bubbleLines.length; i++) {
    rawTokens.push(...tokenizeLineWithPositions(bubbleLines[i].item, i, cursorX, cursorY));
  }
  const allTokens = mergeHyphenatedTokens(rawTokens);
  const sortedByCursor = [...allTokens].sort(
    (a, b) => a.dist - b.dist || a.verticalDist - b.verticalDist || a.centerDist - b.centerDist
  );
  const bubbleWords: string[] = [];
  const seenBubbleWords = new Set<string>();
  for (const tok of sortedByCursor) {
    const cand = isCandidateNameToken(tok.clean, tok.dist <= 14);
    if (!cand || seenBubbleWords.has(cand.norm)) continue;
    seenBubbleWords.add(cand.norm);
    bubbleWords.push(formatReadableName(cand.stripped));
    if (bubbleWords.length >= 6) break;
  }

  const rosterIndex = buildRosterIndex(roster);
  interface MatchedHit {
    printed: string;
    entry: RosterEntry;
    dist: number;
    verticalDist: number;
    centerDist: number;
    score: number;
  }
  const rosterHits: MatchedHit[] = [];

  if (rosterIndex.length > 0 && allTokens.length > 0) {
    // Test 2-grams first (catches "Ken Kaneki", "Renji Yomo", "Gojo Satoru", including across adjacent lines!)
    for (let i = 0; i < allTokens.length - 1; i++) {
      const t1 = allTokens[i];
      const t2 = allTokens[i + 1];
      const sameLine = t1.boxIdx === t2.boxIdx;
      const adjacentLine =
        t2.boxIdx === t1.boxIdx + 1 &&
        Math.abs(t2.cy - t1.cy) <= Math.max(t1.box.height, t2.box.height) * 2.4;
      if (!sameLine && !adjacentLine) continue;

      const bigram = `${t1.clean} ${t2.clean}`;
      const hit = matchCandidateToRoster(bigram, rosterIndex);
      if (hit && hit.score >= 88) {
        const closer =
          t1.dist < t2.dist ||
          (t1.dist === t2.dist &&
            (t1.verticalDist < t2.verticalDist ||
              (t1.verticalDist === t2.verticalDist && t1.centerDist <= t2.centerDist)))
            ? t1
            : t2;
        let pairDist = closer.dist;
        if (sameLine) {
          const minX = Math.min(t1.box.x, t2.box.x);
          const maxX = Math.max(t1.box.x + t1.box.width, t2.box.x + t2.box.width);
          const minY = Math.min(t1.box.y, t2.box.y);
          const maxY = Math.max(t1.box.y + t1.box.height, t2.box.y + t2.box.height);
          pairDist = pointToBoxDistance(cursorX, cursorY, {
            x: minX,
            y: minY,
            width: maxX - minX,
            height: maxY - minY,
          });
        }
        rosterHits.push({
          printed: bigram,
          entry: hit.entry,
          dist: pairDist,
          verticalDist: closer.verticalDist,
          centerDist: closer.centerDist,
          score: hit.score + 12,
        });
      }
    }
    // Test 1-grams
    for (const tok of allTokens) {
      const hit = matchCandidateToRoster(tok.clean, rosterIndex);
      if (hit) {
        rosterHits.push({
          printed: tok.clean,
          entry: hit.entry,
          dist: tok.dist,
          verticalDist: tok.verticalDist,
          centerDist: tok.centerDist,
          score: hit.score,
        });
      }
    }
  }

  let fallbackOtherNames: string[] = [];
  if (rosterHits.length > 0) {
    // Strictly transitive cursor-first ordering: box edge distance -> line vertical distance -> token center distance -> match score
    rosterHits.sort(
      (a, b) =>
        a.dist - b.dist ||
        a.verticalDist - b.verticalDist ||
        a.centerDist - b.centerDist ||
        b.score - a.score
    );
    const primary = rosterHits[0];

    // Don't let a distant roster name hijack the lookup when the cursor sits directly on another non-stopword name token
    const directNonRoster =
      primary.dist >= 32
        ? allTokens.find((tok) => tok.dist <= 10 && isCandidateNameToken(tok.clean, false) !== null)
        : undefined;

    if (!directNonRoster) {
      const seenCanon = new Set<string>([normalizeName(primary.entry.name)]);
      const otherNames: string[] = [];
      for (const h of rosterHits.slice(1)) {
        const cn = normalizeName(h.entry.name);
        if (!seenCanon.has(cn)) {
          seenCanon.add(cn);
          otherNames.push(h.entry.name);
        }
      }
      return {
        hoveredName: primary.printed,
        matchedRosterEntry: primary.entry,
        otherNames,
        bubbleWords,
        bubbleText,
        confidence: avgConfidence,
        highConfidence: true,
      };
    }

    const seenFallback = new Set<string>();
    for (const h of rosterHits) {
      const cn = normalizeName(h.entry.name);
      if (!seenFallback.has(cn)) {
        seenFallback.add(cn);
        fallbackOtherNames.push(h.entry.name);
      }
    }
  }

  // No roster match under cursor: check if the token directly under the cursor looks like a non-stopword name (including digit-botched OCR)
  for (const tok of sortedByCursor) {
    if (tok.dist > 48) break;
    const cand = isCandidateNameToken(tok.clean, tok.dist <= 14);
    if (cand) {
      const idxInAll = allTokens.indexOf(tok);
      const next = allTokens[idxInAll + 1];
      let candidate = cand.stripped;
      if (next && next.dist <= 60 && Math.abs(next.cy - tok.cy) <= 28) {
        const nextCand = isCandidateNameToken(next.clean, false);
        if (nextCand) {
          candidate = `${cand.stripped} ${nextCand.stripped}`;
        }
      }
      const formatted = formatReadableName(candidate);
      return {
        hoveredName: formatted,
        matchedRosterEntry: null,
        otherNames: fallbackOtherNames,
        bubbleWords,
        bubbleText,
        confidence: avgConfidence,
        // Not in roster: if a real series roster is loaded, let Vision verify instead of guessing on random nouns
        highConfidence: roster.length < 15 && avgConfidence >= 0.78 && tok.dist <= 18,
      };
    }
  }

  return {
    hoveredName: null,
    matchedRosterEntry: null,
    otherNames: fallbackOtherNames,
    bubbleWords,
    bubbleText,
    confidence: avgConfidence,
    highConfidence: false,
  };
}
