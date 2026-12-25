<p align="center">
  <img src="./docs/banner.gif" alt="Manga Lens — Spoiler-free character lookup while reading manga" width="700" />
</p>

# Manga Lens

**Spoiler-free manga character identifier and lookup Chrome extension** for `comix.to`, `mangadex.org`, `atsu.moe`, and any English web manga reader you enable.

Hover over any character name in a speech bubble and press **`Shift`** to see who they are up to your exact chapter — local **PP-OCRv6 Small** reads the name in a background Web Worker, **AniList / MyAnimeList (MAL)** supplies the portrait and cast bio, and **OpenRouter** streams a concise **Chapter 1 → N** refresher without spoiling anything ahead of where you are.

## Demos

| Tokyo Ghoul:re (`comix.to`, Ch. 1–2) | Jujutsu Kaisen (`mangadex.org`, Ch. 1–14) |
| :---: | :---: |
| ![Tokyo Ghoul:re demo](./docs/demo-tokyo-ghoul.gif) | ![Jujutsu Kaisen demo](./docs/demo-jujutsu-kaisen.gif) |

## What it does

- **Local PP-OCRv6 Small (Web Worker + WASM):** Reads the hovered speech bubble locally (~100–250 ms, zero vision API calls on normal lettering) with CJK-noise cleanup and hyphenated line-wrap rejoining (`KIRI-\nSHIMA` → `KIRISHIMA`). Falls back to a vision model only if OCR misses or you click **Wrong? ↻**.
- **Chapter 1 → N Synopsis (Phone + PC Friendly):** Always assumes you read Chapters 1 through whatever chapter you're on — even if you read earlier chapters on your phone — and grounds the LLM with spoiler-stripped AniList character profiles so it reminds you who the character is instead of paraphrasing the current bubble.
- **Latency-Routed OpenRouter Streaming:** Uses one OpenRouter API key (`provider.sort: "latency"`) to stream synopses token-by-token from fast hosts (Cerebras, Groq, OpenAI, Claude, DeepSeek, Qwen).
- **Reliable Portraits + Multi-Character Tabs:** Pre-warms up to 100 AniList characters + Jikan/MAL fallback. When two characters appear in the same bubble (or share a surname), switch back and forth cleanly with instant tab caching.
- **Spoiler Shield:** Blocks explicit AniList secret-identity aliases automatically and offers a per-series portrait blur toggle (`Hold to reveal`) for timeskip-heavy manga.

## Install & Build

Requires Node.js 20+.

```bash
git clone https://github.com/GGouda/manga-lens.git
cd manga-lens
npm install
npm run build
```

`npm run build` automatically downloads the weight-surgically optimized [PP-OCRv6 Small EN `.ort` models](https://github.com/GGouda/pp-ocrv6-small-en-ort/releases/tag/v1.0.0) (~11.5 MB, down from ~31 MB) into `public/models/` and compiles the extension into `dist/`.

### Load in Chrome

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the `dist/` folder.
3. Click the **Manga Lens** toolbar icon, paste your [OpenRouter API key](https://openrouter.ai/keys), and click **Verify Key**.
4. Open any chapter on `comix.to`, `mangadex.org`, or `atsu.moe` (or click **Enable on this site** for other readers), hover a character name, and press **`Shift`**.

## Shortcuts

- **`Shift`** (customizable to `Alt` or `Ctrl`): Hover a character name to open its card.
- **`Shift + K`** or **`/`** (while card is open): Quick-search the series cast locally.
- **`Esc`**: Dismiss the active card and cancel any in-flight stream.

## Privacy & API Key Safety

- Your OpenRouter API key is stored **only** in your browser's local `chrome.storage.local` and sent directly from your browser to `openrouter.ai` (or your custom endpoint).
- Speech-bubble OCR runs **100% locally** inside an isolated extension Web Worker via `onnxruntime-web`. Panel crops are only sent to your configured vision fallback model if local OCR cannot read the text or you explicitly click **Wrong? ↻**.

## FAQ

- **How do I check who a manga character is without getting spoiled?**
  Manga Lens detects the series and chapter number you're currently reading, strips AniList `~!spoiler!~` blocks and secret-identity aliases, and constrains the summary strictly to **Chapter 1 through your current chapter**.
- **Which manga reader websites are supported?**
  Works out of the box on `comix.to`, `mangadex.org`, and `atsu.moe`, plus any other English manga reader site via the popup's **Enable on this site** button.
- **What if I read some chapters on my phone or another device?**
  Manga Lens always assumes you've read Chapters 1 → N whenever you're on Chapter N — it never skips earlier-chapter context just because you didn't read them in this browser.
- **Do I need a vision API or GPU?**
  No. Local **PP-OCRv6 Small** runs on CPU via `onnxruntime-web` WASM in a Web Worker, so normal lookups only call a fast text LLM via OpenRouter. Vision fallback is optional and only triggers if OCR misses or you click **Wrong? ↻**.

## License

[MIT](./LICENSE)
