import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchSeriesRosterFromAniList,
  isPortraitEligible,
  lookupCharacterPortraitDetailed,
  matchRosterCharacterDetailed,
  resetPortraitRateLimits,
} from '../src/background/characterPortrait';
import { clearSeries, getCachedPortrait, openDb, putSeriesRoster } from '../src/background/db';
import type { RosterEntry } from '../src/shared/types';

afterEach(() => {
  resetPortraitRateLimits();
  vi.restoreAllMocks();
});

const SAMPLE_ROSTER: RosterEntry[] = [
  {
    name: 'Touka Kirishima',
    alternatives: ['Rabbit'],
    favourites: 6500,
    description: 'A waitress at Anteiku.',
    imageUrl: 'https://s4.anilist.co/touka.jpg',
    source: 'AniList',
  },
  {
    name: 'Ayato Kirishima',
    alternatives: ['Black Rabbit'],
    favourites: 2100,
    description: 'An aggressive young ghoul.',
    imageUrl: 'https://s4.anilist.co/ayato.jpg',
    source: 'AniList',
  },
  {
    name: 'Obito Uchiha',
    alternatives: ['Masked Man'],
    alternativeSpoiler: ['Tobi'],
    favourites: 9000,
    description: 'A Konoha ninja.',
    imageUrl: 'https://s4.anilist.co/obito.jpg',
    source: 'AniList',
  },
];

describe('characterPortrait v2 reliability & spoiler safety', () => {
  it('allows normal alternative nicknames so portraits do not randomly disappear', () => {
    const detail = matchRosterCharacterDetailed(['Rabbit'], SAMPLE_ROSTER);
    expect(detail).not.toBeNull();
    expect(detail?.entry.name).toBe('Touka Kirishima');
    expect(isPortraitEligible(detail!).eligible).toBe(true);
  });

  it('still blocks explicit AniList alternativeSpoiler secret identities (Tobi -> Obito)', () => {
    const detail = matchRosterCharacterDetailed(['Tobi'], SAMPLE_ROSTER);
    expect(detail).not.toBeNull();
    expect(detail?.hitSpoilerAlt).toBe(true);
    expect(isPortraitEligible(detail!).eligible).toBe(false);
  });

  it('resolves shared-surname ties by popularity and exposes siblings in alternateMatches', () => {
    const detail = matchRosterCharacterDetailed(['Kirishima'], SAMPLE_ROSTER);
    expect(detail?.entry.name).toBe('Touka Kirishima');
    expect(detail?.tied).toBe(true);
    expect(detail?.alternateMatches.map((e) => e.name)).toContain('Ayato Kirishima');
  });

  it('fetches 4-page AniList roster with cleaned descriptions and timeskip detection', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              Page: {
                media: [
                  {
                    id: 63327,
                    idMal: 33327,
                    format: 'MANGA',
                    popularity: 250000,
                    title: { romaji: 'Tokyo Ghoul', english: 'Tokyo Ghoul' },
                    synonyms: [],
                  },
                ],
              },
            },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              Media: {
                id: 63327,
                idMal: 33327,
                tags: [{ name: 'Urban Fantasy', rank: 90 }],
                c1: {
                  nodes: [
                    {
                      name: { full: 'Renji Yomo', alternative: ['Raven'], alternativeSpoiler: [] },
                      description: 'Works at **Anteiku**. ~!Secret uncle spoiler!~',
                      favourites: 1800,
                      image: { large: 'https://s4.anilist.co/yomo.jpg' },
                    },
                  ],
                },
                c2: { nodes: [] },
                c3: { nodes: [] },
                c4: { nodes: [] },
              },
            },
          }),
          { status: 200 }
        )
      );

    const res = await fetchSeriesRosterFromAniList('Tokyo Ghoul');
    expect(res.ok).toBe(true);
    expect(res.anilistMediaId).toBe(63327);
    expect(res.roster).toHaveLength(1);
    expect(res.roster[0].description).toBe('Works at Anteiku.');
  });

  it('downloads and caches portraits in IDB v6 and ref-counts clearSeries safely', async () => {
    const db = await openDb();
    await putSeriesRoster(db, {
      seriesId: 'tokyo-ghoul',
      anilistMediaId: 63327,
      malId: 33327,
      roster: SAMPLE_ROSTER,
      fetchedAt: Date.now(),
    });

    const fakeImgBytes = new Uint8Array(300).fill(7);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(fakeImgBytes, { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
    );

    const detail = await lookupCharacterPortraitDetailed(db, 'tokyo-ghoul', 'Tokyo Ghoul', ['Touka']);
    expect(detail.portrait?.source).toBe('AniList');
    expect(detail.referenceBio).toBe('A waitress at Anteiku.');
    expect(await getCachedPortrait(db, 'https://s4.anilist.co/touka.jpg')).toBeDefined();

    await clearSeries(db, 'tokyo-ghoul');
    expect(await getCachedPortrait(db, 'https://s4.anilist.co/touka.jpg')).toBeUndefined();
    db.close();
  });

  it('matches Korean/manhwa romanization variants (Sung Jin-Woo vs Seong Jinwoo)', () => {
    const manhwaRoster: RosterEntry[] = [
      {
        name: 'Sung Jin-Woo',
        alternatives: [],
        favourites: 12000,
        imageUrl: 'https://s4.anilist.co/jinwoo.jpg',
        source: 'AniList',
      },
    ];
    expect(matchRosterCharacterDetailed(['Seong Jinwoo'], manhwaRoster)?.entry.name).toBe('Sung Jin-Woo');
    expect(matchRosterCharacterDetailed(['Jinwoo'], manhwaRoster)?.entry.name).toBe('Sung Jin-Woo');
  });

  it('backs off Jikan requests after 429 instead of hammering the endpoint', async () => {
    const db = await openDb();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { Page: { media: [] } } }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { Page: { characters: [] } } }), { status: 200 })
      )
      .mockResolvedValueOnce(new Response('Too Many Requests', { status: 429, headers: { 'Retry-After': '15' } }));

    await lookupCharacterPortraitDetailed(db, 'jikan-rl-test', 'Obscure Test Manga', ['Taro']);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('api.jikan.moe')).length).toBe(1);

    // Second call skips Jikan due to cooldown
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { Page: { characters: [] } } }), { status: 200 })
    );
    await lookupCharacterPortraitDetailed(db, 'jikan-rl-test', 'Obscure Test Manga', ['Taro']);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('api.jikan.moe')).length).toBe(1);
    db.close();
  });
});
