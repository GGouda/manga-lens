import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildChapterSynopsisMessages,
  cleanReferenceBio,
  clearModelCooldowns,
  detectOpenCodeProtocol,
  normalizeModelForBase,
  OpenRouterProvider,
  resolveOpenRouterBase,
  sanitizeFutureSpoilers,
  verifyOpenRouterKey,
} from '../src/background/openrouter';
import {
  detectProviderPreset,
  getProviderDisplayName,
  normalizeSettingsProviders,
  resolveProviderChain,
  validateApiBase,
} from '../src/shared/types';

afterEach(() => {
  clearModelCooldowns();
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

    // Drops metadata-only profiles once spoilers are removed
    expect(cleanReferenceBio('Height: 172 cm\nAge: 19\n~!Secret late-game plot twist!~')).toBe('');
  });

  it('instructs the model to refuse generic filler when no Reference Profile is found', () => {
    const msgs = buildChapterSynopsisMessages({
      seriesTitle: 'Obscure Manga',
      characterName: 'Taro',
      currentCh: 5,
      referenceBio: '',
    });
    expect(msgs[0].content).toContain('NO GENERIC FILLER');
    expect(msgs[0].content).toContain('Not enough verified info on Taro yet.');
    expect(msgs[1].content).toContain('none found in AniList/MAL');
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
      model: 'nvidia/nemotron-3.5-super-vl:free',
      onDelta: (d) => deltas.push(d),
    });

    expect(out).toBe('Renji Yomo works at Anteiku.');
    expect(deltas).toEqual(['Renji Yomo ', 'works at Anteiku.']);
    const reqInit = fetchMock.mock.calls[0][1] as RequestInit;
    const reqBody = JSON.parse(String(reqInit.body)) as {
      provider?: { sort?: string };
      reasoning?: { enabled?: boolean };
      stream?: boolean;
    };
    expect(reqBody.stream).toBe(true);
    expect(reqBody.provider?.sort).toBe('latency');
    expect(reqBody.reasoning?.enabled).toBe(false);
  });

  it('ignores OpenRouter SSE keepalive comments and surfaces mid-stream error payloads', async () => {
    const sse = [
      ': OPENROUTER PROCESSING\n\n',
      'data: {"error":{"message":"Provider overloaded","code":502}}\n\n',
    ].join('');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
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
        model: 'nvidia/nemotron-3.5-super-vl:free',
      })
    ).rejects.toThrow('Provider overloaded');
  });

  it('sends OpenRouter free fallback models and auto-rotates to next batch on 429', async () => {
    const okSse = 'data: {"choices":[{"delta":{"content":"Fallback bio."}}]}\n\ndata: [DONE]\n\n';
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(okSse));
              controller.close();
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )
      );

    const provider = new OpenRouterProvider('sk-or-test');
    const out = await provider.streamChapterSynopsis({
      seriesTitle: 'Tokyo Ghoul',
      characterName: 'Renji Yomo',
      currentCh: 10,
      model: 'nvidia/nemotron-3.5-super-vl:free',
    });

    expect(out).toBe('Fallback bio.');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)) as { models?: string[] };
    const secondBody = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body)) as { models?: string[] };
    expect(firstBody.models?.length).toBe(3);
    expect(secondBody.models?.[0]).not.toBe(firstBody.models?.[0]);
  });

  it('auto-rotates free fallback batch on 503 provider outage', async () => {
    const okSse = 'data: {"choices":[{"delta":{"content":"Recovered bio."}}]}\n\ndata: [DONE]\n\n';
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{"error":{"message":"Provider returned error","code":503}}', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(okSse));
              controller.close();
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )
      );

    const provider = new OpenRouterProvider('sk-or-test');
    const out = await provider.streamChapterSynopsis({
      seriesTitle: 'Tokyo Ghoul',
      characterName: 'Renji Yomo',
      currentCh: 10,
      model: 'google/gemma-4-26b-a4b-it:free',
    });

    expect(out).toBe('Recovered bio.');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('omits OpenRouter-only fields and headers on OpenCode Zen and localhost custom endpoints and reads non-SSE JSON', async () => {
    const jsonPayload = JSON.stringify({
      choices: [{ message: { content: 'Renji Yomo is a quiet ally at Anteiku.' } }],
    });

    for (const apiBase of ['https://opencode.ai/zen/v1', 'http://127.0.0.1:11434/v1']) {
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(jsonPayload, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );

      const deltas: string[] = [];
      const provider = new OpenRouterProvider('test-key', apiBase);
      const out = await provider.streamChapterSynopsis({
        seriesTitle: 'Tokyo Ghoul',
        characterName: 'Renji Yomo',
        currentCh: 10,
        model: 'custom-model:free',
        onDelta: (d) => deltas.push(d),
      });

      expect(out).toBe('Renji Yomo is a quiet ally at Anteiku.');
      expect(deltas).toEqual(['Renji Yomo is a quiet ally at Anteiku.']);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`${apiBase}/chat/completions`);
      const headers = init.headers as Record<string, string>;
      expect(headers['HTTP-Referer']).toBeUndefined();
      expect(headers['X-Title']).toBeUndefined();

      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(body.provider).toBeUndefined();
      expect(body.models).toBeUndefined();
      expect(body.reasoning).toBeUndefined();
      vi.restoreAllMocks();
    }
  });

  it('omits OpenRouter headers and fields in verifyOpenRouterKey for non-OpenRouter endpoints', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const res = await verifyOpenRouterKey('oc-test', 'https://opencode.ai/zen/v1', 'my-model');
    expect(res.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://opencode.ai/zen/v1/chat/completions');
    const headers = init.headers as Record<string, string>;
    expect(headers['HTTP-Referer']).toBeUndefined();
    expect(headers['X-Title']).toBeUndefined();
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.provider).toBeUndefined();
    expect(body.reasoning).toBeUndefined();
  });

  it('does not retry HTTP-failed batches on mid-stream retry and cancels aborted reader', async () => {
    let cancelled = false;
    const midStreamErr = 'data: {"error":{"message":"Upstream overload","code":503}}\n\n';
    const okSse = 'data: {"choices":[{"delta":{"content":"Third batch bio."}}]}\n\ndata: [DONE]\n\n';

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(midStreamErr));
            },
            cancel() {
              cancelled = true;
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(okSse));
              controller.close();
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )
      );

    const provider = new OpenRouterProvider('sk-or-test');
    const out = await provider.streamChapterSynopsis({
      seriesTitle: 'Tokyo Ghoul',
      characterName: 'Renji Yomo',
      currentCh: 10,
      model: 'custom-vendor/extra-model:free',
    });

    expect(out).toBe('Third batch bio.');
    expect(cancelled).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const batch1 = (JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)) as { models: string[] }).models;
    const batch2 = (JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body)) as { models: string[] }).models;
    const batch3Body = JSON.parse(String((fetchMock.mock.calls[2][1] as RequestInit).body)) as {
      model: string;
      models?: string[];
    };
    const batch3 = batch3Body.models ?? [batch3Body.model];
    for (const m of batch3) {
      expect(batch1).not.toContain(m);
      expect(batch2).not.toContain(m);
    }
  });

  it('rejects invalid apiBase values and blocks spoofed OpenRouter or localhost hostnames', () => {
    expect(resolveOpenRouterBase(undefined)).toBe('https://openrouter.ai/api/v1');
    expect(resolveOpenRouterBase('https://opencode.ai/zen/v1/')).toBe('https://opencode.ai/zen/v1');
    expect(resolveOpenRouterBase('http://localhost:8080/v1')).toBe('http://localhost:8080/v1');
    expect(() => resolveOpenRouterBase('http://example.com/v1')).toThrow();
    expect(() => resolveOpenRouterBase('http://localhost.evil.com/v1')).toThrow();
    expect(() => resolveOpenRouterBase('http://127.0.0.1.evil.com/v1')).toThrow();
    expect(() => resolveOpenRouterBase('https://user:pass@example.com/v1')).toThrow();
    expect(() => resolveOpenRouterBase('https://example.com/v1?key=1')).toThrow();
    expect(validateApiBase('', { allowEmpty: false }).ok).toBe(false);
    expect(detectProviderPreset('https://openrouter.ai.evil.com/api/v1')).toBe('custom');
    expect(getProviderDisplayName('https://openrouter.ai.evil.com/api/v1')).toBe('API provider');
    expect(getProviderDisplayName('https://opencode.ai/zen/v1')).toBe('OpenCode Zen');
  });

  it('uses provider-appropriate error messages for non-OpenRouter 402 responses', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('payment required', { status: 402 }));
    const provider = new OpenRouterProvider('oc-test', 'https://opencode.ai/zen/v1');
    await expect(
      provider.streamChapterSynopsis({
        seriesTitle: 'Tokyo Ghoul',
        characterName: 'Renji Yomo',
        currentCh: 10,
        model: 'paid-model',
      })
    ).rejects.toThrow(/OpenCode Zen/);
  });

  it('parses optional NAME: correction line during streaming without leaking it into the bio', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"NA"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"ME: Susumu Nakoshi\\nSusumu "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"is a former banker living in his car."}}]}\n\n',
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
    let corrected = '';
    const provider = new OpenRouterProvider('sk-or-test');
    const out = await provider.streamChapterSynopsis({
      seriesTitle: 'Homunculus',
      characterName: 'Nak0sh1',
      currentCh: 12,
      bubbleText: 'HEY NAK0SH1!',
      ocrUnverified: true,
      model: 'deepseek/deepseek-v4.1-flash-1214',
      onCorrectedName: (n) => {
        corrected = n;
      },
      onDelta: (d) => deltas.push(d),
    });

    const reqBody = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)) as {
      reasoning?: { effort?: string; exclude?: boolean };
      max_tokens?: number;
    };
    expect(reqBody.reasoning).toEqual({ effort: 'low', exclude: true });
    expect(reqBody.max_tokens).toBe(512);
    expect(corrected).toBe('Susumu Nakoshi');
    expect(out).toBe('Susumu is a former banker living in his car.');
    expect(deltas.join('')).toBe('Susumu is a former banker living in his car.');
  });

  it('routes OpenCode Zen models across /chat/completions, /messages, and /responses and builds dual-provider chain', async () => {
    expect(normalizeModelForBase('opencode/deepseek-v4.1-flash-free', 'https://opencode.ai/zen/v1')).toBe(
      'deepseek-v4.1-flash-free'
    );
    expect(detectOpenCodeProtocol('claude-haiku-5-5')).toBe('messages');
    expect(detectOpenCodeProtocol('muse-ember-1.1-free')).toBe('responses');
    expect(detectOpenCodeProtocol('deepseek-v4.1-flash-free')).toBe('chat-completions');

    const msgSse =
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Anthropic bio."}}\n\n';
    const respSse =
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Responses bio."}\n\n';

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode(msgSse));
              c.close();
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode(respSse));
              c.close();
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        )
      );

    const zen = new OpenRouterProvider('oc-key', 'https://opencode.ai/zen/v1');
    const bio1 = await zen.streamChapterSynopsis({
      seriesTitle: 'Homunculus',
      characterName: 'Susumu Nakoshi',
      currentCh: 10,
      model: 'opencode/claude-haiku-5-5',
    });
    const bio2 = await zen.streamChapterSynopsis({
      seriesTitle: 'Homunculus',
      characterName: 'Susumu Nakoshi',
      currentCh: 10,
      model: 'muse-ember-1.1-free',
    });

    expect(bio1).toBe('Anthropic bio.');
    expect(bio2).toBe('Responses bio.');
    expect(fetchMock.mock.calls[0][0]).toBe('https://opencode.ai/zen/v1/messages');
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>)['anthropic-version']).toBe('2023-06-01');
    expect(fetchMock.mock.calls[1][0]).toBe('https://opencode.ai/zen/v1/responses');

    const dual = normalizeSettingsProviders({
      activeProvider: 'opencode_zen',
      fallbackProvider: 'openrouter',
      providers: {
        openrouter: {
          apiKey: 'sk-or-1',
          synopsisModel: 'deepseek/deepseek-v4.1-flash-1214',
          visionModel: 'deepseek/deepseek-v4.1-flash-1214',
        },
        opencode_zen: {
          apiKey: 'oc-1',
          synopsisModel: 'deepseek-v4.1-flash-free',
          visionModel: 'deepseek-v4.1-flash-free',
        },
        custom: { apiKey: '', apiBase: '', synopsisModel: '', visionModel: '' },
      },
    });
    const chain = resolveProviderChain(dual);
    expect(chain.map((c) => c.preset)).toEqual(['opencode_zen', 'openrouter']);
  });
});
