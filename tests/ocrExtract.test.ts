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

  it('requires Vision confirmation for non-roster words when a full series roster is loaded', () => {
    const fullRoster: RosterEntry[] = Array.from({ length: 16 }, (_, i) => ({
      name: `Character ${i}`,
      alternatives: [],
      imageUrl: `https://s4.anilist.co/c${i}.jpg`,
      source: 'AniList',
    }));
    const items: OcrTextItem[] = [
      { text: 'ENTER THE DUNGEON', box: { x: 100, y: 180, width: 190, height: 24 }, confidence: 0.94 },
    ];
    const res = extractCursorTargetFromOcr(items, 245, 192, fullRoster);
    expect(res.matchedRosterEntry).toBeNull();
    expect(res.highConfidence).toBe(false);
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

  it('matches concatenated manhwa names against hyphenated roster entries', () => {
    const manhwaRoster: RosterEntry[] = [
      {
        name: 'Sung Jin-Woo',
        alternatives: [],
        favourites: 12000,
        imageUrl: 'https://s4.anilist.co/jinwoo.jpg',
        source: 'AniList',
      },
    ];
    const items: OcrTextItem[] = [
      { text: 'HEY JINWOO!', box: { x: 120, y: 180, width: 160, height: 24 }, confidence: 0.93 },
    ];
    const res = extractCursorTargetFromOcr(items, 210, 192, manhwaRoster);
    expect(res.highConfidence).toBe(true);
    expect(res.matchedRosterEntry?.name).toBe('Sung Jin-Woo');
  });

  it('picks the exact hovered name even when a more popular or 2-gram name is within 20px', () => {
    const items: OcrTextItem[] = [
      { text: 'KEN KANEKI, YOMO!', box: { x: 100, y: 180, width: 170, height: 24 }, confidence: 0.95 },
    ];
    const onYomo = extractCursorTargetFromOcr(items, 226, 192, TOKYO_GHOUL_ROSTER);
    expect(onYomo.matchedRosterEntry?.name).toBe('Renji Yomo');
    expect(onYomo.otherNames).toContain('Ken Kaneki');

    const stacked: OcrTextItem[] = [
      { text: 'KANEKI AND', box: { x: 140, y: 162, width: 110, height: 26 }, confidence: 0.94 },
      { text: 'YOMO LEFT', box: { x: 140, y: 184, width: 110, height: 26 }, confidence: 0.94 },
    ];
    const onLine2Yomo = extractCursorTargetFromOcr(stacked, 165, 192, TOKYO_GHOUL_ROSTER);
    expect(onLine2Yomo.matchedRosterEntry?.name).toBe('Renji Yomo');
    expect(onLine2Yomo.otherNames).toContain('Ken Kaneki');

    const tightPunct: OcrTextItem[] = [
      { text: 'KANEKI/YOMO', box: { x: 130, y: 180, width: 120, height: 24 }, confidence: 0.93 },
    ];
    expect(extractCursorTargetFromOcr(tightPunct, 225, 192, TOKYO_GHOUL_ROSTER).matchedRosterEntry?.name).toBe('Renji Yomo');
    expect(extractCursorTargetFromOcr(tightPunct, 155, 192, TOKYO_GHOUL_ROSTER).matchedRosterEntry?.name).toBe('Ken Kaneki');

    const nonRosterUnderCursor: OcrTextItem[] = [
      { text: 'TOUKA AND KOUTAROU', box: { x: 80, y: 180, width: 220, height: 24 }, confidence: 0.94 },
    ];
    const onKoutarou = extractCursorTargetFromOcr(nonRosterUnderCursor, 255, 192, TOKYO_GHOUL_ROSTER);
    expect(onKoutarou.hoveredName).toBe('Koutarou');
    expect(onKoutarou.otherNames).toContain('Touka Kirishima');

    const botchedNonRoster: OcrTextItem[] = [
      { text: 'HEY NAK0SH1!', box: { x: 120, y: 180, width: 150, height: 24 }, confidence: 0.88 },
    ];
    const onBotched = extractCursorTargetFromOcr(botchedNonRoster, 210, 192, TOKYO_GHOUL_ROSTER);
    expect(onBotched.hoveredName).toBe('Nakoshi');
    expect(onBotched.bubbleWords).toContain('Nakoshi');
  });
});
