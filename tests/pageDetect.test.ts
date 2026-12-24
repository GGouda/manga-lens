import { describe, expect, it } from 'vitest';
import { detectReaderPage } from '../src/shared/pageDetect';

describe('detectReaderPage', () => {
  it('parses comix.to float and zero chapters', () => {
    const res = detectReaderPage(
      'https://comix.to/title/jujutsu-kaisen-abc12/99123-chapter-12.5',
      'Jujutsu Kaisen Chapter 12.5 - Comix'
    );
    expect(res).toEqual({
      seriesId: 'jujutsu kaisen',
      seriesTitle: 'Jujutsu Kaisen',
      ch: 12.5,
      site: 'comix.to',
    });

    const chZero = detectReaderPage(
      'https://comix.to/title/chainsaw-man/chapter-0',
      'Chainsaw Man Chapter 0 | Comix'
    );
    expect(chZero?.ch).toBe(0);
    expect(chZero?.seriesId).toBe('chainsaw man');

    // When comix.to document.title is just "Comix", fall back to URL slug (stripping ID)
    const bareTitle = detectReaderPage(
      'https://comix.to/title/3yd22-tokyo-ghoul/8788742-chapter-11',
      'Comix'
    );
    expect(bareTitle).toEqual({
      seriesId: 'tokyo ghoul',
      seriesTitle: 'Tokyo Ghoul',
      ch: 11,
      site: 'comix.to',
    });
  });

  it('parses mangadex.org chapter URLs using document title', () => {
    const res = detectReaderPage(
      'https://mangadex.org/chapter/11111111-2222-3333-4444-555555555555/4',
      'Frieren: Beyond Journey’s End - Ch. 120 - MangaDex'
    );
    expect(res?.site).toBe('mangadex.org');
    expect(res?.ch).toBe(120);
    expect(res?.seriesTitle).toBe('Frieren: Beyond Journey’s End');
    expect(res?.seriesId).toContain('frieren');

    // Chapter-first format on MangaDex
    const chFirst = detectReaderPage(
      'https://mangadex.org/chapter/11111111-2222-3333-4444-555555555555/1',
      'Vol. 5 Ch. 42 - Dandadan - MangaDex'
    );
    expect(chFirst?.ch).toBe(42);
    expect(chFirst?.seriesTitle).toBe('Dandadan');
  });

  it('preserves numeric and ordinal manga titles in slugs and ignores stale ogTitle', () => {
    const mob = detectReaderPage(
      'https://comix.to/title/mob-psycho-100/4441-chapter-15',
      'Comix'
    );
    expect(mob?.seriesTitle).toBe('Mob Psycho 100');
    expect(mob?.seriesId).toBe('mob psycho 100');

    const boys = detectReaderPage(
      'https://comix.to/title/20th-century-boys-a9x2/881-chapter-3',
      'Comix'
    );
    expect(boys?.seriesTitle).toBe('20th Century Boys');

    // Stale bare ogTitle should not override updated document.title after SPA navigation
    const spa = detectReaderPage(
      'https://comix.to/title/3yd22-tokyo-ghoul/8788743-chapter-12',
      'Read Tokyo Ghoul Chapter 12 - Comix',
      'Comix'
    );
    expect(spa?.seriesTitle).toBe('Tokyo Ghoul');
    expect(spa?.seriesId).toBe('tokyo ghoul');
    expect(spa?.ch).toBe(12);
  });

  it('parses atsu.moe chapter URLs and ignores series overview pages', () => {
    const ch1 = detectReaderPage(
      'https://atsu.moe/read/hQLA/YYAtG#rs=p:1',
      'The Hero’s Bereaved Family - Chapter 1',
      'The Hero’s Bereaved Family - Chapter 1'
    );
    expect(ch1).toEqual({
      seriesId: 'the hero s bereaved family',
      seriesTitle: 'The Hero’s Bereaved Family',
      ch: 1,
      site: 'atsu.moe',
    });

    const overview = detectReaderPage(
      'https://atsu.moe/manga/hQLA',
      'The Hero’s Bereaved Family - Atsumaru'
    );
    expect(overview).toBeNull();
  });

  it('parses generic manga reader sites', () => {
    const res = detectReaderPage(
      'https://example-manga.org/read/one-piece/chapter-1044',
      'One Piece Chapter 1044 - Read Manga Online'
    );
    expect(res).toEqual({
      seriesId: 'one piece',
      seriesTitle: 'One Piece',
      ch: 1044,
      site: 'generic',
    });

    const ep = detectReaderPage(
      'https://example-manga.org/read/solo-leveling/episode-45',
      'Solo Leveling Ep. 45 - Read Manga Online'
    );
    expect(ep).toEqual({
      seriesId: 'solo leveling',
      seriesTitle: 'Solo Leveling',
      ch: 45,
      site: 'generic',
    });
  });
});
