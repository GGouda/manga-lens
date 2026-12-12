export class RateLimitError extends Error {
  constructor(
    public readonly retryAfterMs: number,
    message = 'API rate limit reached'
  ) {
    super(message);
    this.name = 'RateLimitError';
  }
}

export interface VisionNameResult {
  hovered_name: string | null;
  other_names: string[];
  bubble_text: string;
}

const DEFAULT_API_BASE = 'https://openrouter.ai/api/v1';

export function resolveOpenRouterBase(apiBase?: string): string {
  const trimmed = apiBase?.trim().replace(/\/+$/, '');
  if (trimmed && (trimmed.startsWith('https://') || trimmed.startsWith('http://127.0.0.1') || trimmed.startsWith('http://localhost'))) {
    return trimmed;
  }
  return DEFAULT_API_BASE;
}

function isOpenRouterUrl(base: string): boolean {
  return /^https:\/\/openrouter\.ai\b/i.test(base);
}

/**
 * Strips explicit AniList `~! ... !~` spoiler blocks and markdown noise from reference bios
 * before passing them as grounding to the LLM.
 */
export function cleanReferenceBio(raw?: string | null): string {
  if (!raw) return '';
  let text = raw
    // Remove AniList spoiler tags (including multiline)
    .replace(/~!([\s\S]*?)!~/g, ' ')
    // Remove HTML tags
    .replace(/<[^>]+>/g, ' ')
    // Unwrap markdown links [label](url) -> label
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Remove bold/italic/heading markers
    .replace(/[*_~`#]+/g, '')
    // Collapse boilerplate metadata lines like "Height: 170cm\nAge: 19" into compact text
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (text.length > 700) {
    const cut = text.slice(0, 700);
    const lastPeriod = cut.lastIndexOf('.');
    text = lastPeriod > 350 ? cut.slice(0, lastPeriod + 1) : cut.trim();
  }
  return text;
}

// Precision future-spoiler guard: ONLY strips blatant future-tense leaks, never Ch 1..N backstory
const FUTURE_SPOILER_RE =
  /\b(?:turns\s+out\s+to\s+be|later\s+(?:becomes?|reveals?|betrays?|dies?|joins?|turns?|kills?|discovers?|is\s+revealed)|eventually\s+(?:becomes?|dies?|betrays?|reveals?|joins?|kills?)|will\s+(?:later|eventually)\b|in\s+(?:a\s+)?later\s+(?:chapter|arc|volume))\b/i;

export function sanitizeFutureSpoilers(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const sentences = cleaned.match(/[^.!?]+(?:[.!?]+|$)/g) ?? [cleaned];
  const kept = sentences.map((s) => s.trim()).filter((s) => s && !FUTURE_SPOILER_RE.test(s));
  return kept.join(' ').trim() || cleaned;
}

export function buildChapterSynopsisMessages(opts: {
  seriesTitle: string;
  characterName: string;
  currentCh: number;
  referenceBio?: string;
  bubbleText?: string;
}): Array<{ role: 'system' | 'user'; content: string }> {
  const hasCh = Number.isFinite(opts.currentCh) && opts.currentCh > 0;
  const chLabel = hasCh ? `Chapter ${opts.currentCh}` : 'early in the series';

  const system = hasCh
    ? `You write concise, accurate manga character refreshers (2-3 plain sentences, max ~60 words).
The reader is currently on Chapter ${opts.currentCh} and has ALREADY READ Chapters 1 through ${opts.currentCh} (even if they read earlier chapters on another device).
RULES:
1. Summarize who this character is and what the reader knows about them across Chapters 1 through ${opts.currentCh}: their role, affiliation/relationships, and key moments up to Chapter ${opts.currentCh}.
2. NEVER just paraphrase or describe the current speech bubble! Remind the reader who this character is from Chapters 1-${opts.currentCh}.
3. STRICT ANTI-SPOILER: Never reveal or hint at ANY event, twist, death, betrayal, power-up, or secret identity that occurs AFTER Chapter ${opts.currentCh}. Do not use foreshadowing words like "later", "eventually", "turns out", or "for now".
4. Plain text only. No markdown, no bullet lists, no preamble like "Sure!" or "Up to Chapter X:".`
    : `You write concise, accurate manga character refreshers (2-3 plain sentences, max ~60 words).
The reader's exact chapter number is unknown, so summarize who this character is from their early-series introduction (role, affiliation, look/personality) without late-series spoilers.
NEVER just paraphrase the current speech bubble. Plain text only, no markdown or preamble.`;

  const userLines = [
    `Series: ${opts.seriesTitle || 'Unknown'}`,
    `Character: ${opts.characterName}`,
    `Reader Progress: Read Chapters 1 through ${chLabel}`,
  ];
  if (opts.referenceBio) {
    userLines.push(`Reference Profile (spoilers stripped; filter strictly to <= ${chLabel}): ${opts.referenceBio}`);
  }
  if (opts.bubbleText) {
    userLines.push(`Current panel quote (for disambiguation only — do NOT just summarize this quote): "${opts.bubbleText.slice(0, 120)}"`);
  }
  userLines.push(`Write the 2-3 sentence refresher of what the reader knows about ${opts.characterName} from Chapters 1 to ${chLabel}:`);

  return [
    { role: 'system', content: system },
    { role: 'user', content: userLines.join('\n') },
  ];
}

const VISION_NAME_SYSTEM_PROMPT = `You read a 384x384 manga panel crop with a small red open-center reticle centered at (192,192).
Identify ONLY the character name printed inside or nearest the red reticle center. Never invent names not printed in the image.
Return strict JSON only:
{"hovered_name":"exact printed name or null","other_names":["any other character names in the same bubble"],"bubble_text":"short quote of the bubble text"}`;

const NULL_NAME_RE = /^(?:null|none|n\/a|unknown|unnamed)$/i;

function sanitizeName(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed || NULL_NAME_RE.test(trimmed)) return null;
  return trimmed;
}

function parseVisionJson(raw: string): VisionNameResult {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const inner = (fenced ? fenced[1] : trimmed).trim();
  const start = inner.indexOf('{');
  const end = inner.lastIndexOf('}');
  const jsonStr = start >= 0 && end > start ? inner.slice(start, end + 1) : inner;

  try {
    const obj = JSON.parse(jsonStr.replace(/,\s*([}\]])/g, '$1')) as Record<string, unknown>;
    const hovered = sanitizeName(obj.hovered_name);
    const others = Array.isArray(obj.other_names)
      ? obj.other_names.map(sanitizeName).filter((x): x is string => x !== null)
      : [];
    const bubble = typeof obj.bubble_text === 'string' ? obj.bubble_text.slice(0, 120) : '';
    return { hovered_name: hovered, other_names: others, bubble_text: bubble };
  } catch {
    return { hovered_name: null, other_names: [], bubble_text: '' };
  }
}

export class OpenRouterProvider {
  private readonly apiBase: string;
  constructor(
    private readonly apiKey: string,
    apiBase?: string
  ) {
    this.apiBase = resolveOpenRouterBase(apiBase);
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.apiKey}`,
    };
    if (isOpenRouterUrl(this.apiBase)) {
      headers['HTTP-Referer'] = 'https://manga-lens.local';
      headers['X-Title'] = 'Manga Lens';
    }
    return headers;
  }

  private async handleHttpError(res: Response, model: string): Promise<never> {
    const errText = await res.text().catch(() => '');
    if (res.status === 429) {
      const retryAfter = Number.parseFloat(res.headers.get('Retry-After') ?? '');
      const waitMs = Number.isFinite(retryAfter) ? Math.max(retryAfter * 1000, 5_000) : 20_000;
      throw new RateLimitError(waitMs, `Rate limit hit on ${model} — retry in ~${Math.ceil(waitMs / 1000)}s.`);
    }
    if (res.status === 402) {
      throw new Error('OpenRouter credits exhausted. Add credits or switch to a :free model in the popup.');
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error('Invalid OpenRouter API key. Check your key in the popup.');
    }
    throw new Error(`API ${res.status} (${model}): ${errText.slice(0, 180)}`);
  }

  async streamChapterSynopsis(opts: {
    seriesTitle: string;
    characterName: string;
    currentCh: number;
    referenceBio?: string;
    bubbleText?: string;
    model: string;
    signal?: AbortSignal;
    onDelta?: (delta: string, fullText: string) => void;
  }): Promise<string> {
    const messages = buildChapterSynopsisMessages(opts);
    const body: Record<string, unknown> = {
      model: opts.model,
      messages,
      temperature: 0.2,
      max_tokens: 180,
      stream: true,
    };
    if (isOpenRouterUrl(this.apiBase)) {
      body.provider = { sort: 'latency', allow_fallbacks: true };
    }

    const timeoutSignal = AbortSignal.timeout(15_000);
    const signal =
      opts.signal && AbortSignal.any ? AbortSignal.any([opts.signal, timeoutSignal]) : opts.signal ?? timeoutSignal;

    const res = await fetch(`${this.apiBase}/chat/completions`, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      await this.handleHttpError(res, opts.model);
    }

    if (!res.body) {
      const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const text = json.choices?.[0]?.message?.content?.trim() ?? '';
      return sanitizeFutureSpoilers(text);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let chunk: {
            error?: { message?: string; code?: number };
            choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>;
          };
          try {
            chunk = JSON.parse(payload);
          } catch {
            continue;
          }
          if (chunk.error) {
            throw new Error(chunk.error.message || `Stream error (${chunk.error.code ?? 'provider'})`);
          }
          const delta = chunk.choices?.[0]?.delta?.content ?? chunk.choices?.[0]?.message?.content ?? '';
          if (delta) {
            full += delta;
            opts.onDelta?.(delta, full);
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    return sanitizeFutureSpoilers(full);
  }

  async identifyCursorNameVision(opts: {
    reticleCropDataUrl: string;
    seriesTitle: string;
    model: string;
    signal?: AbortSignal;
  }): Promise<VisionNameResult> {
    const body: Record<string, unknown> = {
      model: opts.model,
      temperature: 0.1,
      max_tokens: 90,
      messages: [
        { role: 'system', content: VISION_NAME_SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: `Series: ${opts.seriesTitle || 'Unknown'}\nRead the character name nearest the red reticle center.`,
            },
            {
              type: 'image_url',
              image_url: { url: opts.reticleCropDataUrl },
            },
          ],
        },
      ],
    };
    if (isOpenRouterUrl(this.apiBase)) {
      body.provider = { sort: 'latency', allow_fallbacks: true };
    }

    const timeoutSignal = AbortSignal.timeout(15_000);
    const signal =
      opts.signal && AbortSignal.any ? AbortSignal.any([opts.signal, timeoutSignal]) : opts.signal ?? timeoutSignal;

    const res = await fetch(`${this.apiBase}/chat/completions`, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      await this.handleHttpError(res, opts.model);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const raw = data.choices?.[0]?.message?.content ?? '';
    return parseVisionJson(raw);
  }
}

export async function verifyOpenRouterKey(
  apiKey: string,
  apiBase?: string,
  model = 'meta-llama/llama-3.3-70b-instruct'
): Promise<{ ok: true; model: string; latencyMs: number }> {
  const base = resolveOpenRouterBase(apiBase);
  const t0 = performance.now();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey.trim()}`,
  };
  if (isOpenRouterUrl(base)) {
    headers['HTTP-Referer'] = 'https://manga-lens.local';
    headers['X-Title'] = 'Manga Lens';
  }
  const body: Record<string, unknown> = {
    model,
    messages: [{ role: 'user', content: 'Reply OK' }],
    max_tokens: 4,
    temperature: 0,
  };
  if (isOpenRouterUrl(base)) {
    body.provider = { sort: 'latency', allow_fallbacks: true };
  }
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Key check failed (${res.status}): ${errText.slice(0, 160)}`);
  }
  return { ok: true, model, latencyMs: Math.round(performance.now() - t0) };
}
