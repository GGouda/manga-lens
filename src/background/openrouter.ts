import { getProviderDisplayName, isOpenCodeZenUrl, isOpenRouterUrl, validateApiBase } from '../shared/types';

export type OpenCodeProtocol = 'chat-completions' | 'messages' | 'responses';

export function normalizeModelForBase(model: string, apiBase: string): string {
  const trimmed = model.trim();
  if (isOpenCodeZenUrl(apiBase)) {
    return trimmed.replace(/^opencode\//i, '');
  }
  return trimmed;
}

export function detectOpenCodeProtocol(model: string): OpenCodeProtocol {
  const clean = model.trim().replace(/^opencode\//i, '');
  if (/^claude-/i.test(clean)) return 'messages';
  if (/^(?:gpt-5|gpt-6|muse-ember)/i.test(clean)) return 'responses';
  return 'chat-completions';
}

function parseDataUrlBase64(dataUrl: string): { mediaType: string; data: string } | null {
  const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/i);
  if (!m) return null;
  return { mediaType: m[1], data: m[2] };
}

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

export function resolveOpenRouterBase(apiBase?: string): string {
  const res = validateApiBase(apiBase, { allowEmpty: true });
  if (!res.ok) {
    throw new Error(res.error);
  }
  return res.url;
}

const FREE_SYNOPSIS_POOL = [
  'openrouter/free',
  'z-ai/glm-5.3:free',
  'google/gemma-4-31b-it:free',
  'google/gemma-4-26b-a4b-it:free',
  'prime-intellect/intellect-4:free',
  'nvidia/nemotron-3.5-super-vl:free',
] as const;

const FREE_VISION_POOL = [
  'openrouter/free',
  'google/gemma-4-26b-a4b-it:free',
  'google/gemma-4-31b-it:free',
  'nvidia/nemotron-3.5-super-vl:free',
] as const;

const RETRYABLE_HTTP_STATUS = new Set([408, 429, 500, 502, 503, 504, 529]);
const PER_MODEL_429_COOLDOWN_MS = 18_000;
const PER_MODEL_5XX_COOLDOWN_MS = 30_000;
const modelCooldowns = new Map<string, number>();

export function clearModelCooldowns(): void {
  modelCooldowns.clear();
}

function isFreeModelId(model: string): boolean {
  return model === 'openrouter/free' || model.endsWith(':free');
}

function buildModelCandidates(primary: string, pool: readonly string[]): string[] {
  if (!isFreeModelId(primary)) return [primary];
  const now = Date.now();
  const ordered = Array.from(new Set([primary, ...pool]));
  const fresh = ordered.filter((m) => (modelCooldowns.get(m) ?? 0) <= now);
  const cooled = ordered.filter((m) => (modelCooldowns.get(m) ?? 0) > now);
  return [...fresh, ...cooled];
}

function parseRetryAfterMs(res: Response): number {
  const retryAfter = Number.parseFloat(res.headers.get('Retry-After') ?? '');
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(30_000, Math.max(2_000, Math.round(retryAfter * 1000)));
  }
  return 5_000;
}

/**
 * Strips explicit AniList `~! ... !~` spoiler blocks and markdown noise from reference bios
 * before passing them as grounding to the LLM.
 */
const METADATA_ONLY_LINE_RE =
  /(?:^|\s)(?:age|height|weight|birthday|birth\s*date|blood\s*type|gender|sex|likes|dislikes|status|species|race|hair\s*color|eye\s*color|zodiac|sign|voice\s*actor|seiyuu)\s*:\s*[^.,;\n]+/gi;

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

  // Discard profiles that contain only stat fields (e.g. "Height: 170cm Age: 19") after spoiler stripping
  const proseOnly = text
    .replace(METADATA_ONLY_LINE_RE, ' ')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim();
  if (proseOnly.length < 10) return '';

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
  ocrUnverified?: boolean;
}): Array<{ role: 'system' | 'user'; content: string }> {
  const hasCh = Number.isFinite(opts.currentCh) && opts.currentCh > 0;
  const chLabel = hasCh ? `Chapter ${opts.currentCh}` : 'early in the series';
  const ocrRule = opts.ocrUnverified
    ? `\n6. OCR / SPELLING TOLERANCE: The queried name may have OCR typos (0/O, 1/I/l, dropped/swapped letters), nicknames, or alternate scanlation romanization. Use the series, chapter, and bubble quote to infer which character is meant. If you correct the spelling or resolve a nickname/partial name to their known character name, start with a single first line "NAME: <Canonical Name>" followed by a newline, then write the refresher.`
    : '';

  const system = hasCh
    ? `You write concise, accurate manga character refreshers (2-3 plain sentences, max ~60 words).
The reader is currently on Chapter ${opts.currentCh} and has ALREADY READ Chapters 1 through ${opts.currentCh} (even if they read earlier chapters on another device).
RULES:
1. Summarize who this character is and what the reader knows about them across Chapters 1 through ${opts.currentCh}: their role, affiliation/relationships, and key moments up to Chapter ${opts.currentCh}.
2. NEVER just paraphrase or describe the current speech bubble! Remind the reader who this character is from Chapters 1-${opts.currentCh}.
3. STRICT ANTI-SPOILER: Never reveal or hint at ANY event, twist, death, betrayal, power-up, or secret identity that occurs AFTER Chapter ${opts.currentCh}. Do not use foreshadowing words like "later", "eventually", "turns out", or "for now".
4. NO GENERIC FILLER / NO GUESSING: Never invent vague statements that could apply to any character (e.g. "a supporting character involved in the story" or "plays an important role alongside the protagonist"). If no Reference Profile is given AND you do not know concrete, specific facts about THIS exact character in THIS exact series up to Chapter ${opts.currentCh}, reply ONLY with: "Not enough verified info on ${opts.characterName} yet."
5. Plain text only. No markdown, no bullet lists, no preamble like "Sure!" or "Up to Chapter X:".${ocrRule}`
    : `You write concise, accurate manga character refreshers (2-3 plain sentences, max ~60 words).
The reader's exact chapter number is unknown, so summarize who this character is from their early-series introduction (role, affiliation, look/personality) without late-series spoilers.
NEVER just paraphrase the current speech bubble, and NEVER invent vague generic filler. If no Reference Profile is given AND you do not know concrete, specific facts about THIS exact character in THIS exact series, reply ONLY with: "Not enough verified info on ${opts.characterName} yet."
Plain text only, no markdown or preamble.${ocrRule}`;

  const userLines = [
    `Series: ${opts.seriesTitle || 'Unknown'}`,
    opts.ocrUnverified
      ? `Character (raw OCR or typed spelling — may contain typos/nicknames): ${opts.characterName}`
      : `Character: ${opts.characterName}`,
    `Reader Progress: Read Chapters 1 through ${chLabel}`,
  ];
  if (opts.referenceBio) {
    userLines.push(`Reference Profile (spoilers stripped; filter strictly to <= ${chLabel}): ${opts.referenceBio}`);
  } else {
    userLines.push(
      `Reference Profile: (none found in AniList/MAL — ONLY write a refresher if you are genuinely certain of concrete facts about ${opts.characterName} in ${opts.seriesTitle || 'this series'}; otherwise reply "Not enough verified info on ${opts.characterName} yet.")`
    );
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
Identify the exact character name printed directly inside or closest to the red reticle center. If multiple names appear in the same sentence or bubble, hovered_name MUST be the one closest to the reticle center and any others go in other_names. Never invent names not printed in the image.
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
      const waitMs = parseRetryAfterMs(res);
      let detail = '';
      try {
        const parsed = JSON.parse(errText) as { error?: { message?: string } };
        if (parsed.error?.message) detail = ` (${parsed.error.message.slice(0, 100)})`;
      } catch {
        // ignore non-JSON body
      }
      throw new RateLimitError(waitMs, `Rate limit hit on ${model}${detail} — retry in ~${Math.ceil(waitMs / 1000)}s.`);
    }
    const label = getProviderDisplayName(this.apiBase);
    if (res.status === 402) {
      throw new Error(
        isOpenRouterUrl(this.apiBase)
          ? 'OpenRouter credits exhausted. Add credits or switch to a :free model in the popup.'
          : `${label} credits or balance exhausted. Check your account or switch models in the popup.`
      );
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        isOpenRouterUrl(this.apiBase)
          ? 'Invalid OpenRouter API key. Check your key in the popup.'
          : label === 'OpenCode Zen'
            ? `OpenCode Zen rejected this request (${res.status}). Check your API key and confirm the model allows external API access.`
            : `Invalid or unauthorized ${label} key (${res.status}). Check your key in the popup.`
      );
    }
    if (res.status === 400 && isOpenCodeZenUrl(this.apiBase)) {
      throw new Error(
        `OpenCode Zen rejected model "${model}" (400). Use an OpenCode Zen model ID (e.g. deepseek-v4.1-flash-free, mimo-v2.6-flash-free, or claude-haiku-5-5).${errText ? ` ${errText.slice(0, 120)}` : ''}`
      );
    }
    throw new Error(`API ${res.status} (${model}): ${errText.slice(0, 180)}`);
  }

  private async fetchWithFreeFallback(
    baseBody: Record<string, unknown>,
    primaryModel: string,
    pool: readonly string[],
    signal: AbortSignal,
    failedModels?: Set<string>
  ): Promise<{ res: Response; modelUsed: string; batch: string[]; allCandidates: string[] }> {
    const isOr = isOpenRouterUrl(this.apiBase);
    const allCandidates = isOr ? buildModelCandidates(primaryModel, pool) : [primaryModel];
    const candidates = failedModels && failedModels.size > 0
      ? allCandidates.filter((m) => !failedModels.has(m))
      : allCandidates;
    if (candidates.length === 0) {
      throw new Error(`All configured models for ${primaryModel} failed in this request.`);
    }
    // OpenRouter's `models` array handles up to 3 fallbacks server-side per request; if a batch fails with 429/5xx, try the next batch.
    const batches: string[][] = [];
    for (let i = 0; i < candidates.length; i += 3) {
      batches.push(candidates.slice(i, i + 3));
    }

    let lastRes: Response | null = null;
    let lastModel = primaryModel;

    for (let b = 0; b < batches.length; b++) {
      const batch = batches[b];
      const body: Record<string, unknown> = {
        ...baseBody,
        model: batch[0],
      };
      if (isOr) {
        body.provider = { sort: 'latency', allow_fallbacks: true };
        if (body.reasoning === undefined) {
          body.reasoning = { enabled: false };
        }
        if (batch.length > 1) {
          body.models = batch;
        }
      }
      const res = await fetch(`${this.apiBase}/chat/completions`, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(body),
        signal,
      });
      if (res.ok) {
        return { res, modelUsed: batch[0], batch, allCandidates };
      }
      lastRes = res;
      lastModel = batch[0];
      const isRetryable = RETRYABLE_HTTP_STATUS.has(res.status);
      if (isRetryable) {
        const cooldownMs = res.status === 429 ? PER_MODEL_429_COOLDOWN_MS : PER_MODEL_5XX_COOLDOWN_MS;
        const until = Date.now() + cooldownMs;
        for (const m of batch) {
          modelCooldowns.set(m, until);
          failedModels?.add(m);
        }
      }
      if (isRetryable && b < batches.length - 1) {
        await res.text().catch(() => '');
        if (res.status === 429 && !signal.aborted) {
          await new Promise((r) => setTimeout(r, 350));
        }
        continue;
      }
      await this.handleHttpError(res, lastModel);
    }

    return await this.handleHttpError(lastRes!, lastModel);
  }

  async streamChapterSynopsis(opts: {
    seriesTitle: string;
    characterName: string;
    currentCh: number;
    referenceBio?: string;
    bubbleText?: string;
    ocrUnverified?: boolean;
    model: string;
    signal?: AbortSignal;
    onDelta?: (delta: string, fullText: string) => void;
    onCorrectedName?: (canonicalName: string) => void;
  }): Promise<string> {
    const messages = buildChapterSynopsisMessages(opts);
    const effectiveModel = normalizeModelForBase(opts.model, this.apiBase);
    const isOr = isOpenRouterUrl(this.apiBase);
    const isZen = isOpenCodeZenUrl(this.apiBase);
    const zenProtocol: OpenCodeProtocol = isZen ? detectOpenCodeProtocol(effectiveModel) : 'chat-completions';
    const useLowReasoning = Boolean(opts.ocrUnverified && isOr);
    // OpenCode Zen chat-completions models (e.g. deepseek-v4.1-flash-free, big-pickle) emit reasoning_content tokens before content; give enough headroom so content is never starved
    const maxTokens = useLowReasoning ? 512 : isZen ? 1024 : opts.ocrUnverified ? 210 : 180;
    const baseBody: Record<string, unknown> = {
      messages,
      temperature: 0.1,
      max_tokens: maxTokens,
      stream: true,
      ...(useLowReasoning ? { reasoning: { effort: 'low', exclude: true } } : {}),
    };

    const parseOptionalNameHeader = (raw: string): { correctedName: string | null; body: string } => {
      const m = raw.match(/^\s*NAME\s*:\s*([^\r\n]+)(?:\r?\n([\s\S]*))?$/i);
      if (!m) return { correctedName: null, body: raw };
      const cleanedName = m[1].trim().replace(/^["'\[*`]+|["'\]*`]+$/g, '').trim();
      const body = (m[2] ?? '').replace(/^\s+/, '');
      if (!cleanedName || cleanedName.length > 60 || NULL_NAME_RE.test(cleanedName)) {
        return { correctedName: null, body };
      }
      return { correctedName: cleanedName, body };
    };

    const timeoutSignal = AbortSignal.timeout(15_000);
    const signal =
      opts.signal && AbortSignal.any ? AbortSignal.any([opts.signal, timeoutSignal]) : opts.signal ?? timeoutSignal;

    if (isZen && zenProtocol !== 'chat-completions') {
      return await this.streamOpenCodeNonChat({
        protocol: zenProtocol,
        model: effectiveModel,
        messages,
        maxTokens,
        ocrUnverified: Boolean(opts.ocrUnverified),
        parseOptionalNameHeader,
        signal,
        onDelta: opts.onDelta,
        onCorrectedName: opts.onCorrectedName,
      });
    }

    const failedModels = new Set<string>();
    const maxAttempts = isOr && isFreeModelId(effectiveModel) ? 2 : 1;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const { res, batch, allCandidates } = await this.fetchWithFreeFallback(
        baseBody,
        effectiveModel,
        FREE_SYNOPSIS_POOL,
        signal,
        failedModels
      );

      const contentType = res.headers.get('content-type')?.toLowerCase() ?? '';
      const isJsonResponse = contentType.includes('application/json') || contentType.includes('+json');
      if (!res.body || isJsonResponse) {
        const json = (await res.json()) as {
          error?: { message?: string; code?: number };
          choices?: Array<{ message?: { content?: string }; text?: string }>;
        };
        if (json.error) {
          throw new Error(json.error.message || `Provider error (${json.error.code ?? 'json'})`);
        }
        const rawOut = (json.choices?.[0]?.message?.content ?? json.choices?.[0]?.text ?? '').trim();
        const parsed = opts.ocrUnverified ? parseOptionalNameHeader(rawOut) : { correctedName: null, body: rawOut };
        if (parsed.correctedName) opts.onCorrectedName?.(parsed.correctedName);
        const clean = sanitizeFutureSpoilers(parsed.body);
        if (clean) opts.onDelta?.(clean, clean);
        return clean;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let rawText = '';
      let sawDataLine = false;
      let full = '';
      let pendingPrefix = '';
      let prefixResolved = !opts.ocrUnverified;
      let retryNextBatch = false;
      let streamDone = false;

      const emitBioDelta = (piece: string): void => {
        if (!piece) return;
        full += piece;
        opts.onDelta?.(piece, full);
      };

      const feedTextDelta = (delta: string): void => {
        if (prefixResolved) {
          emitBioDelta(delta);
          return;
        }
        pendingPrefix += delta;
        const trimmedStart = pendingPrefix.replace(/^\s+/, '');
        if (!trimmedStart) return;
        const upper = trimmedStart.toUpperCase();
        const maybeNameHeader =
          'NAME:'.startsWith(upper.slice(0, Math.min(upper.length, 5))) || /^NAME\s*:/i.test(trimmedStart);
        if (!maybeNameHeader) {
          prefixResolved = true;
          const flush = pendingPrefix;
          pendingPrefix = '';
          emitBioDelta(flush);
          return;
        }
        if (pendingPrefix.includes('\n')) {
          prefixResolved = true;
          const parsed = parseOptionalNameHeader(pendingPrefix);
          pendingPrefix = '';
          if (parsed.correctedName) opts.onCorrectedName?.(parsed.correctedName);
          if (parsed.body) emitBioDelta(parsed.body);
        } else if (pendingPrefix.length > 75) {
          prefixResolved = true;
          const flush = pendingPrefix;
          pendingPrefix = '';
          emitBioDelta(flush);
        }
      };

      const processLine = (line: string): void => {
        if (!line.startsWith('data:')) return;
        sawDataLine = true;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') return;
        let chunk: {
          error?: { message?: string; code?: number };
          choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>;
        };
        try {
          chunk = JSON.parse(payload);
        } catch {
          return;
        }
        if (chunk.error) {
          const errCode = Number(chunk.error.code ?? 0);
          if (
            full.length === 0 &&
            pendingPrefix.length === 0 &&
            attempt < maxAttempts - 1 &&
            RETRYABLE_HTTP_STATUS.has(errCode)
          ) {
            const until = Date.now() + (errCode === 429 ? PER_MODEL_429_COOLDOWN_MS : PER_MODEL_5XX_COOLDOWN_MS);
            for (const m of batch) {
              modelCooldowns.set(m, until);
              failedModels.add(m);
            }
            if (allCandidates.some((m) => !failedModels.has(m))) {
              retryNextBatch = true;
              return;
            }
          }
          throw new Error(chunk.error.message || `Stream error (${chunk.error.code ?? 'provider'})`);
        }
        const delta = chunk.choices?.[0]?.delta?.content ?? chunk.choices?.[0]?.message?.content ?? '';
        if (delta) {
          feedTextDelta(delta);
        }
      };

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) {
            streamDone = true;
            break;
          }
          const decoded = decoder.decode(value, { stream: true });
          if (!sawDataLine && rawText.length < 16_384) {
            rawText += decoded;
          }
          buffer += decoded;
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            processLine(line);
            if (retryNextBatch) break;
          }
          if (retryNextBatch) break;
        }
        if (!retryNextBatch) {
          const tail = decoder.decode();
          if (tail) {
            if (!sawDataLine && rawText.length < 16_384) rawText += tail;
            buffer += tail;
          }
          if (buffer) {
            processLine(buffer);
          }
          if (!prefixResolved && pendingPrefix) {
            prefixResolved = true;
            const parsed = parseOptionalNameHeader(pendingPrefix);
            pendingPrefix = '';
            if (parsed.correctedName) opts.onCorrectedName?.(parsed.correctedName);
            if (parsed.body) emitBioDelta(parsed.body);
          }
        }
      } finally {
        if (retryNextBatch || !streamDone) {
          await reader.cancel().catch(() => {});
        }
        reader.releaseLock();
      }

      if (retryNextBatch) continue;
      if (!sawDataLine && full.length === 0 && rawText.trim().startsWith('{')) {
        let json: {
          error?: { message?: string; code?: number };
          choices?: Array<{ message?: { content?: string }; text?: string }>;
        } | null = null;
        try {
          json = JSON.parse(rawText);
        } catch {
          json = null;
        }
        if (json) {
          if (json.error) {
            throw new Error(json.error.message || `Provider error (${json.error.code ?? 'json'})`);
          }
          const rawOut = (json.choices?.[0]?.message?.content ?? json.choices?.[0]?.text ?? '').trim();
          const parsed = opts.ocrUnverified ? parseOptionalNameHeader(rawOut) : { correctedName: null, body: rawOut };
          if (parsed.correctedName) opts.onCorrectedName?.(parsed.correctedName);
          const clean = sanitizeFutureSpoilers(parsed.body);
          if (clean) opts.onDelta?.(clean, clean);
          return clean;
        }
      }
      return sanitizeFutureSpoilers(full);
    }

    return '';
  }

  private async streamOpenCodeNonChat(opts: {
    protocol: 'messages' | 'responses';
    model: string;
    messages: Array<{ role: 'system' | 'user'; content: string }>;
    maxTokens: number;
    ocrUnverified: boolean;
    parseOptionalNameHeader: (raw: string) => { correctedName: string | null; body: string };
    signal: AbortSignal;
    onDelta?: (delta: string, fullText: string) => void;
    onCorrectedName?: (canonicalName: string) => void;
  }): Promise<string> {
    const systemText = opts.messages.find((m) => m.role === 'system')?.content ?? '';
    const userText = opts.messages.find((m) => m.role === 'user')?.content ?? '';
    const isMessages = opts.protocol === 'messages';
    const url = `${this.apiBase}/${isMessages ? 'messages' : 'responses'}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.apiKey}`,
    };
    if (isMessages) {
      headers['x-api-key'] = this.apiKey;
      headers['anthropic-version'] = '2023-06-01';
    }
    const body = isMessages
      ? {
          model: opts.model,
          max_tokens: opts.maxTokens,
          temperature: 0.1,
          system: systemText,
          messages: [{ role: 'user', content: userText }],
          stream: true,
        }
      : {
          model: opts.model,
          instructions: systemText,
          input: userText,
          max_output_tokens: opts.maxTokens,
          stream: true,
        };

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: opts.signal,
    });
    if (!res.ok) {
      await this.handleHttpError(res, opts.model);
    }

    const extractJsonText = (json: Record<string, unknown>): string => {
      if (isMessages) {
        const blocks = Array.isArray(json.content) ? (json.content as Array<{ type?: string; text?: string }>) : [];
        return blocks
          .filter((b) => b.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text)
          .join('')
          .trim();
      }
      if (typeof json.output_text === 'string') return json.output_text.trim();
      const outputs = Array.isArray(json.output)
        ? (json.output as Array<{ content?: Array<{ type?: string; text?: string }> }>)
        : [];
      return outputs
        .flatMap((o) => o.content ?? [])
        .map((c) => (typeof c.text === 'string' ? c.text : ''))
        .join('')
        .trim();
    };

    const contentType = res.headers.get('content-type')?.toLowerCase() ?? '';
    if (!res.body || contentType.includes('application/json') || contentType.includes('+json')) {
      const json = (await res.json()) as Record<string, unknown> & { error?: { message?: string } };
      if (json.error) throw new Error(json.error.message || 'OpenCode Zen error');
      const rawOut = extractJsonText(json);
      const parsed = opts.ocrUnverified ? opts.parseOptionalNameHeader(rawOut) : { correctedName: null, body: rawOut };
      if (parsed.correctedName) opts.onCorrectedName?.(parsed.correctedName);
      const clean = sanitizeFutureSpoilers(parsed.body);
      if (clean) opts.onDelta?.(clean, clean);
      return clean;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';
    let pendingPrefix = '';
    let prefixResolved = !opts.ocrUnverified;

    const emitBio = (piece: string): void => {
      if (!piece) return;
      full += piece;
      opts.onDelta?.(piece, full);
    };

    const feedDelta = (delta: string): void => {
      if (prefixResolved) {
        emitBio(delta);
        return;
      }
      pendingPrefix += delta;
      const trimmedStart = pendingPrefix.replace(/^\s+/, '');
      if (!trimmedStart) return;
      const upper = trimmedStart.toUpperCase();
      const maybeNameHeader =
        'NAME:'.startsWith(upper.slice(0, Math.min(upper.length, 5))) || /^NAME\s*:/i.test(trimmedStart);
      if (!maybeNameHeader) {
        prefixResolved = true;
        const flush = pendingPrefix;
        pendingPrefix = '';
        emitBio(flush);
        return;
      }
      if (pendingPrefix.includes('\n')) {
        prefixResolved = true;
        const parsed = opts.parseOptionalNameHeader(pendingPrefix);
        pendingPrefix = '';
        if (parsed.correctedName) opts.onCorrectedName?.(parsed.correctedName);
        if (parsed.body) emitBio(parsed.body);
      } else if (pendingPrefix.length > 75) {
        prefixResolved = true;
        const flush = pendingPrefix;
        pendingPrefix = '';
        emitBio(flush);
      }
    };

    const processLine = (line: string): void => {
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(payload) as Record<string, unknown>;
      } catch {
        return;
      }
      if (ev.error && typeof ev.error === 'object') {
        const msg = (ev.error as { message?: string }).message;
        throw new Error(msg || 'OpenCode Zen stream error');
      }
      if (isMessages) {
        if (ev.type === 'content_block_delta') {
          const d = ev.delta as { type?: string; text?: string } | undefined;
          if (d?.type === 'text_delta' && d.text) feedDelta(d.text);
        }
      } else {
        if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string') {
          feedDelta(ev.delta);
        }
      }
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) processLine(line);
      }
      const tail = decoder.decode();
      if (tail) buffer += tail;
      if (buffer) processLine(buffer);
      if (!prefixResolved && pendingPrefix) {
        prefixResolved = true;
        const parsed = opts.parseOptionalNameHeader(pendingPrefix);
        pendingPrefix = '';
        if (parsed.correctedName) opts.onCorrectedName?.(parsed.correctedName);
        if (parsed.body) emitBio(parsed.body);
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
    const effectiveModel = normalizeModelForBase(opts.model, this.apiBase);
    const isZen = isOpenCodeZenUrl(this.apiBase);
    const zenProtocol: OpenCodeProtocol = isZen ? detectOpenCodeProtocol(effectiveModel) : 'chat-completions';

    const timeoutSignal = AbortSignal.timeout(15_000);
    const signal =
      opts.signal && AbortSignal.any ? AbortSignal.any([opts.signal, timeoutSignal]) : opts.signal ?? timeoutSignal;

    if (isZen && zenProtocol === 'messages') {
      const parsedImg = parseDataUrlBase64(opts.reticleCropDataUrl);
      const userContent: unknown[] = [
        { type: 'text', text: `Series: ${opts.seriesTitle || 'Unknown'}\nRead the character name nearest the red reticle center.` },
      ];
      if (parsedImg) {
        userContent.push({
          type: 'image',
          source: { type: 'base64', media_type: parsedImg.mediaType, data: parsedImg.data },
        });
      }
      const res = await fetch(`${this.apiBase}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
          'x-api-key': this.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: effectiveModel,
          max_tokens: 180,
          temperature: 0.1,
          system: VISION_NAME_SYSTEM_PROMPT,
          messages: [{ role: 'user', content: userContent }],
        }),
        signal,
      });
      if (!res.ok) await this.handleHttpError(res, effectiveModel);
      const data = (await res.json()) as { content?: Array<{ type?: string; text?: string }> };
      const raw = (data.content ?? []).map((c) => c.text ?? '').join('');
      return parseVisionJson(raw);
    }

    if (isZen && zenProtocol === 'responses') {
      const res = await fetch(`${this.apiBase}/responses`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: effectiveModel,
          instructions: VISION_NAME_SYSTEM_PROMPT,
          max_output_tokens: 180,
          input: [
            {
              role: 'user',
              content: [
                {
                  type: 'input_text',
                  text: `Series: ${opts.seriesTitle || 'Unknown'}\nRead the character name nearest the red reticle center.`,
                },
                {
                  type: 'input_image',
                  image_url: opts.reticleCropDataUrl,
                },
              ],
            },
          ],
        }),
        signal,
      });
      if (!res.ok) await this.handleHttpError(res, effectiveModel);
      const data = (await res.json()) as {
        output_text?: string;
        output?: Array<{ content?: Array<{ text?: string }> }>;
      };
      const raw =
        data.output_text ??
        (data.output ?? [])
          .flatMap((o) => o.content ?? [])
          .map((c) => c.text ?? '')
          .join('');
      return parseVisionJson(raw);
    }

    const baseBody: Record<string, unknown> = {
      temperature: 0.1,
      max_tokens: isZen ? 384 : 90,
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

    const { res } = await this.fetchWithFreeFallback(baseBody, effectiveModel, FREE_VISION_POOL, signal);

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
  model = 'deepseek/deepseek-v4.1-flash-1214'
): Promise<{ ok: true; model: string; latencyMs: number }> {
  const base = resolveOpenRouterBase(apiBase);
  const effectiveModel = normalizeModelForBase(model, base);
  const isOr = isOpenRouterUrl(base);
  const isZen = isOpenCodeZenUrl(base);
  const zenProtocol: OpenCodeProtocol = isZen ? detectOpenCodeProtocol(effectiveModel) : 'chat-completions';
  const t0 = performance.now();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey.trim()}`,
  };
  if (isOr) {
    headers['HTTP-Referer'] = 'https://manga-lens.local';
    headers['X-Title'] = 'Manga Lens';
  }
  if (isZen && zenProtocol === 'messages') {
    headers['x-api-key'] = apiKey.trim();
    headers['anthropic-version'] = '2023-06-01';
  }

  let endpoint = `${base}/chat/completions`;
  let body: Record<string, unknown> = {
    model: effectiveModel,
    messages: [{ role: 'user', content: 'Reply OK' }],
    max_tokens: isZen ? 64 : 16,
    temperature: 0,
  };
  if (isOr) {
    body.provider = { sort: 'latency', allow_fallbacks: true };
    body.reasoning = { enabled: false };
  } else if (isZen && zenProtocol === 'messages') {
    endpoint = `${base}/messages`;
    body = {
      model: effectiveModel,
      max_tokens: 32,
      messages: [{ role: 'user', content: 'Reply OK' }],
    };
  } else if (isZen && zenProtocol === 'responses') {
    endpoint = `${base}/responses`;
    body = {
      model: effectiveModel,
      input: 'Reply OK',
      max_output_tokens: 32,
    };
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (res.status === 400 && isZen) {
      throw new Error(
        `OpenCode Zen rejected model "${effectiveModel}" (400). Use an OpenCode Zen model ID (e.g. deepseek-v4.1-flash-free, mimo-v2.6-flash-free, or claude-haiku-5-5).${errText ? ` ${errText.slice(0, 120)}` : ''}`
      );
    }
    throw new Error(`Key check failed (${res.status}): ${errText.slice(0, 160)}`);
  }
  return { ok: true, model: effectiveModel, latencyMs: Math.round(performance.now() - t0) };
}
