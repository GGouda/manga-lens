import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildChapterSynopsisMessages,
  cleanReferenceBio,
  OpenRouterProvider,
  sanitizeFutureSpoilers,
} from '../src/background/openrouter';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('OpenRouter Ch 1->N grounded synopsis engine', () => {
  it('strips AniList spoiler tags and markdown noise from reference bios', () => {
    const raw =
      'Renji Yomo is a quiet ghoul working at **Anteiku**. ~!He is secretly Touka and Ayato\'s uncle and later fights Arima.!~ [More](https://anilist.co)';
    const clean = cleanReferenceBio(raw);
    expect(clean).toContain('Renji Yomo is a quiet ghoul working at Anteiku.');
    expect(clean).not.toContain('uncle');
    expect(clean).not.toContain('Arima');
    expect(clean).not.toContain('**');
  });

  it('builds a Ch 1->N prompt that assumes reader read chapters 1..N across devices and forbids bubble paraphrasing', () => {
    const msgs = buildChapterSynopsisMessages({
      seriesTitle: 'Tokyo Ghoul',
      characterName: 'Renji Yomo',
      currentCh: 10,
      referenceBio: 'A calm, tall ghoul who works for Yoshimura at Anteiku.',
      bubbleText: 'ARE YOU YOMO...?',
    });
    expect(msgs[0].content).toContain('Chapters 1 through 10');
    expect(msgs[0].content).toContain('NEVER just paraphrase');
    expect(msgs[0].content).toContain('AFTER Chapter 10');
    expect(msgs[1].content).toContain('Reference Profile');
    expect(msgs[1].content).toContain('Yoshimura at Anteiku');
  });

  it('preserves valid Ch 1..N backstory while stripping blatant future-tense spoilers', () => {
    const bio =
      'Renji Yomo is the quiet right-hand man of Yoshimura and older brother of Hikari. He later betrays the ward in chapter 90.';
    const clean = sanitizeFutureSpoilers(bio);
    expect(clean).toContain('right-hand man of Yoshimura');
    expect(clean).not.toContain('later betrays');
  });

  it('streams SSE deltas from OpenRouter with latency routing', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"Renji Yomo "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"works at Anteiku."}}]}\n\n',
      'data: [DONE]\n\n',
    ].join('');

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sse));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      )
    );

    const deltas: string[] = [];
    const provider = new OpenRouterProvider('sk-or-test');
    const out = await provider.streamChapterSynopsis({
      seriesTitle: 'Tokyo Ghoul',
      characterName: 'Renji Yomo',
      currentCh: 10,
      model: 'meta-llama/llama-3.3-70b-instruct',
      onDelta: (d) => deltas.push(d),
    });

    expect(out).toBe('Renji Yomo works at Anteiku.');
    expect(deltas).toEqual(['Renji Yomo ', 'works at Anteiku.']);
    const reqInit = fetchMock.mock.calls[0][1] as RequestInit;
    const reqBody = JSON.parse(String(reqInit.body)) as { provider?: { sort?: string }; stream?: boolean };
    expect(reqBody.stream).toBe(true);
    expect(reqBody.provider?.sort).toBe('latency');
  });

  it('ignores OpenRouter SSE keepalive comments and surfaces mid-stream error payloads', async () => {
    const sse = [
      ': OPENROUTER PROCESSING\n\n',
      'data: {"error":{"message":"Provider overloaded","code":502}}\n\n',
    ].join('');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(sse));
            controller.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      )
    );

    const provider = new OpenRouterProvider('sk-or-test');
    await expect(
      provider.streamChapterSynopsis({
        seriesTitle: 'Tokyo Ghoul',
        characterName: 'Renji Yomo',
        currentCh: 10,
        model: 'meta-llama/llama-3.3-70b-instruct',
      })
    ).rejects.toThrow('Provider overloaded');
  });
});
