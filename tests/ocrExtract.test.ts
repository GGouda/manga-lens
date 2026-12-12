import { describe, expect, it } from 'vitest';
import { extractCursorTargetFromOcr } from '../src/shared/ocrExtract';
import type { OcrTextItem, RosterEntry } from '../src/shared/types';

const TOKYO_GHOUL_ROSTER: RosterEntry[] = [
  {
    name: 'Ken Kaneki',
    alternatives: ['Eyepatch'],
    favourites: 15000,
    imageUrl: 'https://s4.anilist.co/kaneki.jpg',
    source: 'AniList',
  },
  {
    name: 'Renji Yomo',
    alternatives: ['Raven'],
    favourites: 1800,
    imageUrl: 'https://s4.anilist.co/yomo.jpg',
    source: 'AniList',
  },
  {
    name: 'Touka Kirishima',
    alternatives: ['Rabbit'],
    favourites: 6500,
    imageUrl: 'https://s4.anilist.co/touka.jpg',
    source: 'AniList',
  },
];

describe('extractCursorTargetFromOcr', () => {
  it('extracts Yomo from an ALL-CAPS speech bubble while ignoring stopwords', () => {
    const items: OcrTextItem[] = [
      { text: 'ARE', box: { x: 165, y: 150, width: 55, height: 22 }, confidence: 0.96 },
      { text: 'YOU YOMO', box: { x: 145, y: 180, width: 110, height: 24 }, confidence: 0.94 },
      { text: '...?', box: { x: 175, y: 210, width: 35, height: 18 }, confidence: 0.85 },
    ];
    const res = extractCursorTargetFromOcr(items, 192, 192, TOKYO_GHOUL_ROSTER);
    expect(res.highConfidence).toBe(true);
    expect(res.matchedRosterEntry?.name).toBe('Renji Yomo');
    expect(res.bubbleText).toContain('ARE YOU YOMO');
  });

  it('repairs 1-character OCR digit/letter slips against the series roster', () => {
    const items: OcrTextItem[] = [
      { text: 'WATCH OUT KANEKl!', box: { x: 110, y: 180, width: 170, height: 24 }, confidence: 0.89 },
    ];
    const res = extractCursorTargetFromOcr(items, 230, 192, TOKYO_GHOUL_ROSTER);
    expect(res.highConfidence).toBe(true);
    expect(res.matchedRosterEntry?.name).toBe('Ken Kaneki');
  });

  it('collects other roster names in the same bubble as secondary tabs', () => {
    const items: OcrTextItem[] = [
      { text: 'TOUKA AND YOMO', box: { x: 100, y: 180, width: 190, height: 24 }, confidence: 0.95 },
      { text: 'WENT TO ANTEIKU', box: { x: 100, y: 210, width: 190, height: 24 }, confidence: 0.93 },
    ];
    const res = extractCursorTargetFromOcr(items, 125, 192, TOKYO_GHOUL_ROSTER);
    expect(res.matchedRosterEntry?.name).toBe('Touka Kirishima');
    expect(res.otherNames).toContain('Renji Yomo');
  });

  it('returns null when cursor is far from any text or only on English stopwords', () => {
    const items: OcrTextItem[] = [
      { text: 'GET IN.', box: { x: 160, y: 180, width: 70, height: 22 }, confidence: 0.95 },
    ];
    const res = extractCursorTargetFromOcr(items, 192, 192, TOKYO_GHOUL_ROSTER);
    expect(res.hoveredName).toBeNull();
    expect(res.highConfidence).toBe(false);
  });

  it('accepts a clear non-roster proper name directly under cursor', () => {
    const items: OcrTextItem[] = [
      { text: 'CALL KOUTAROU NOW', box: { x: 100, y: 180, width: 190, height: 24 }, confidence: 0.92 },
    ];
    const res = extractCursorTargetFromOcr(items, 195, 192, TOKYO_GHOUL_ROSTER);
    expect(res.hoveredName).toBe('Koutarou');
    expect(res.highConfidence).toBe(true);
  });

  it('strips stray CJK/non-Latin noise from multilingual PP-OCRv6 output', () => {
    const items: OcrTextItem[] = [
      { text: 'ARE YOU 口YOMOの...?', box: { x: 120, y: 180, width: 160, height: 24 }, confidence: 0.91 },
    ];
    const res = extractCursorTargetFromOcr(items, 192, 192, TOKYO_GHOUL_ROSTER);
    expect(res.highConfidence).toBe(true);
    expect(res.matchedRosterEntry?.name).toBe('Renji Yomo');
    expect(res.bubbleText).not.toMatch(/[口の]/);
  });

  it('rejoins hyphenated line wraps in narrow manga speech bubbles', () => {
    const items: OcrTextItem[] = [
      { text: 'WATCH OUT KIRI-', box: { x: 110, y: 170, width: 160, height: 22 }, confidence: 0.92 },
      { text: 'SHIMA!', box: { x: 130, y: 196, width: 90, height: 22 }, confidence: 0.94 },
    ];
    const res = extractCursorTargetFromOcr(items, 180, 192, TOKYO_GHOUL_ROSTER);
    expect(res.highConfidence).toBe(true);
    expect(res.matchedRosterEntry?.name).toBe('Touka Kirishima');
  });

  it('rejoins hyphenated line wraps with 1-char wrap tails', () => {
    const items: OcrTextItem[] = [
      { text: 'ARE YOU YOM-', box: { x: 110, y: 170, width: 160, height: 22 }, confidence: 0.92 },
      { text: 'O?', box: { x: 130, y: 196, width: 40, height: 22 }, confidence: 0.91 },
    ];
    const res = extractCursorTargetFromOcr(items, 180, 192, TOKYO_GHOUL_ROSTER);
    expect(res.highConfidence).toBe(true);
    expect(res.matchedRosterEntry?.name).toBe('Renji Yomo');
  });
});
