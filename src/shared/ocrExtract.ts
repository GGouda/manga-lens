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
  dist: number;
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

function tokenizeLineWithPositions(item: OcrTextItem, boxIdx: number, cursorX: number, cursorY: number): PositionedToken[] {
  const cleanedLine = stripNonLatinNoise(item.text);
  const rawParts = cleanedLine.split(/\s+/).filter(Boolean);
  if (rawParts.length === 0) return [];
  const totalChars = Math.max(1, cleanedLine.length);
  const out: PositionedToken[] = [];
  let charPos = 0;

  for (let i = 0; i < rawParts.length; i++) {
    const raw = rawParts[i];
    const foundAt = cleanedLine.indexOf(raw, charPos);
    const startChar = foundAt >= 0 ? foundAt : charPos;
    const endChar = startChar + raw.length;
    charPos = endChar;

    // Preserve trailing hyphen and 1-char wrap tails (e.g. "YOM-" + "O") for mergeHyphenatedTokens
    const clean = raw
      .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9'’-]+$/g, '')
      .replace(/['’`]s$/i, '');
    if (clean.length < 1 || !/[A-Za-z]/.test(clean)) continue;

    const x0 = item.box.x + (startChar / totalChars) * item.box.width;
    const x1 = item.box.x + (endChar / totalChars) * item.box.width;
    const tokBox: OcrBox = {
      x: x0,
      y: item.box.y,
      width: Math.max(4, x1 - x0),
      height: item.box.height,
    };
    out.push({
      raw,
      clean,
      dist: pointToBoxDistance(cursorX, cursorY, tokBox),
      cx: (x0 + x1) / 2,
      cy: item.box.y + item.box.height / 2,
      boxIdx,
      tokIdx: i,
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
      merged.push({
        ...cur,
        raw: `${cur.raw}${next.raw}`,
        clean: `${cur.clean.slice(0, -1)}${next.clean}`,
        dist: Math.min(cur.dist, next.dist),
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
  /** Joined text of the hovered speech bubble for context. */
  bubbleText: string;
  /** Average confidence of lines in the hovered bubble. */
  confidence: number;
  /** True if we matched a known roster character (high confidence, skip cloud vision). */
  highConfidence: boolean;
}

export function extractCursorTargetFromOcr(
  items: OcrTextItem[],
  cursorX: number,
  cursorY: number,
  roster: RosterEntry[]
): ExtractedOcrTarget {
  const valid = items.filter((it) => it.text.trim().length > 0 && it.confidence >= 0.35);
  if (valid.length === 0) {
    return { hoveredName: null, matchedRosterEntry: null, otherNames: [], bubbleText: '', confidence: 0, highConfidence: false };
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
    return { hoveredName: null, matchedRosterEntry: null, otherNames: [], bubbleText: '', confidence: 0, highConfidence: false };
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

  const rosterIndex = buildRosterIndex(roster);
  interface MatchedHit {
    printed: string;
    entry: RosterEntry;
    dist: number;
    score: number;
  }
  const rosterHits: MatchedHit[] = [];

  if (rosterIndex.length > 0 && allTokens.length > 0) {
    // Test 2-grams first (catches "Ken Kaneki", "Renji Yomo", "Gojo Satoru", including across adjacent lines!)
    for (let i = 0; i < allTokens.length - 1; i++) {
      const t1 = allTokens[i];
      const t2 = allTokens[i + 1];
      const pairDist = Math.min(t1.dist, t2.dist);
      const bigram = `${t1.clean} ${t2.clean}`;
      const hit = matchCandidateToRoster(bigram, rosterIndex);
      if (hit && hit.score >= 88) {
        rosterHits.push({ printed: bigram, entry: hit.entry, dist: pairDist, score: hit.score + 12 });
      }
    }
    // Test 1-grams
    for (const tok of allTokens) {
      const hit = matchCandidateToRoster(tok.clean, rosterIndex);
      if (hit) {
        rosterHits.push({ printed: tok.clean, entry: hit.entry, dist: tok.dist, score: hit.score });
      }
    }
  }

  if (rosterHits.length > 0) {
    // Pick the roster match closest to the cursor; if two hits are within 20px of cursor, prefer higher score (2-gram > 1-gram)
    rosterHits.sort((a, b) => {
      if (Math.abs(a.dist - b.dist) <= 22) {
        return b.score - a.score;
      }
      return a.dist - b.dist;
    });
    const primary = rosterHits[0];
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
      bubbleText,
      confidence: avgConfidence,
      highConfidence: true,
    };
  }

  // No roster match: check if the token directly under the cursor looks like a non-stopword name
  const sortedByCursor = [...allTokens].sort((a, b) => a.dist - b.dist);
  for (const tok of sortedByCursor) {
    if (tok.dist > 36) break;
    const stripped = stripHonorifics(tok.clean);
    const norm = normalizeName(stripped);
    if (
      norm.length >= 3 &&
      /^[a-z][a-z'-]+$/.test(norm) &&
      !ENGLISH_STOPWORDS.has(norm) &&
      !isAmbiguousTitle(norm)
    ) {
      // Check if an adjacent token is also a non-stopword name token (e.g. "FIRST LAST")
      const idxInAll = allTokens.indexOf(tok);
      const next = allTokens[idxInAll + 1];
      let candidate = stripped;
      if (next && next.dist <= 55 && Math.abs(next.cy - tok.cy) <= 28) {
        const nextNorm = normalizeName(stripHonorifics(next.clean));
        if (
          nextNorm.length >= 3 &&
          /^[a-z][a-z'-]+$/.test(nextNorm) &&
          !ENGLISH_STOPWORDS.has(nextNorm) &&
          !isAmbiguousTitle(nextNorm)
        ) {
          candidate = `${stripped} ${stripHonorifics(next.clean)}`;
        }
      }
      // Title-case ALL-CAPS manga lettering cleanly (e.g. "YOMO" -> "Yomo")
      const formatted =
        candidate === candidate.toUpperCase()
          ? candidate
              .toLowerCase()
              .replace(/\b[a-z]/g, (c) => c.toUpperCase())
          : candidate;
      return {
        hoveredName: formatted,
        matchedRosterEntry: null,
        otherNames: [],
        bubbleText,
        confidence: avgConfidence,
        // Not in roster: only high confidence if OCR confidence is strong AND cursor is directly on the word
        highConfidence: avgConfidence >= 0.78 && tok.dist <= 18,
      };
    }
  }

  return {
    hoveredName: null,
    matchedRosterEntry: null,
    otherNames: [],
    bubbleText,
    confidence: avgConfidence,
    highConfidence: false,
  };
}
