# Plan: AI in Neo

Status: approved 2026-12-13 ("Let's implement"). All decisions settled (see §5). Built phase by phase on branch `ai`: all seven phases done (2026-12-13), not yet tried on a real phone.

This plan turns ideas [001](001-ai-in-manuscript-tabs.md)–[007](007-creative-tab.md) and the [general rules](README.md#general-rules) into a build order, grounded in how Neo is actually built (see `AGENTS.md`).

## 1. What Neo's code tells us

- **Plain Electron, no framework, no bundler.** The window is `index.html` + `app/*.js` sharing one global scope, loaded in the order in `scripts/app-files.js`. New window code goes in new `app/` files added to that list.
- **The renderer never touches disk or secrets.** Every capability is three pieces: `ipcMain.handle` in `main.js`, a method on `window.neo` in `preload.js`, and the call site in `app/`.
- **There is already an AI precedent:** painted covers. `art.js` runs in the main process, calls OpenAI's `/models` and `/chat/completions` with `fetch`, and the key lives encrypted in `userData/secrets.json` via `safeStorage` (`readSecret`, `secret:set`, `secret:has` in `main.js`). We follow the same pattern.
- **Features are switchable.** `FEATURES` in `app/core.js` plus `featureOn(key)`; a new feature defaults off. Options lives in `app/options.js`.
- **Books are plain files.** `book-…/book.json`, `chapters/<id>.html`, `notes.html`, `notes-<chapter>.html`, `outline.html` and the outline cards' `book.sectionNotes`. Sidecars can be written through `json:write` (any single-segment `<name>.json` in the book folder).
- **Libraries sync** (iCloud, Syncthing). Never rewrite unchanged files on a timer.
- **Hard product rules:** nothing interrupts the writer mid-sentence (no popups or notifications while typing); controls stay hidden until hover or focus; match `styles.css` tokens.
- **Tabs:** `#tabs` in the bottom bar, `switchTab(name)` in `app/tabs.js`, `TAB_ORDER` in `app/typing-rules.js` (⌥⌘←/→ cycling), `sidePaneForTab` for the right-hand pane.
- **Snapshots** (`app/saving.js`) are chapter-level with a `textHash` per chapter; automatic ones are thinned after 30 days.

## 2. Architecture

```
app/ai-*.js (tabs, UI)  →  window.neo.ai.*  →  main.js IPC  →  ai.js (main process)  →  local LLM
                                                                   ├─ client (OpenAI / Anthropic formats)
                                                                   ├─ queue (max 4 concurrent)
                                                                   └─ prompt builder + context cap
```

On the desktop, all network calls run in the **main process**. That keeps the key out of the window, sidesteps CORS and CSP for LAN endpoints, and matches `art.js`.

**Pocket (the phone app) is in scope** (decision). Pocket has no main process: its `window.neo` is `pocket/www/pocket-bridge.js` on top of Capacitor. So the AI client is written as a plain module with no Electron dependency (like `manuscript.js`, which runs in both). The desktop runs it in `main.js` behind IPC. Pocket runs it inside the bridge, using Capacitor's built-in native HTTP (`CapacitorHttp`, part of `@capacitor/core`, so no new dependency) to avoid CORS. The `app/` code calls `window.neo.ai.*` either way.

```
desktop:  app/ai-*.js → window.neo.ai.* (preload) → main.js IPC → ai-client.js → LLM
pocket:   app/ai-*.js → window.neo.ai.* (pocket-bridge.js) → ai-client.js + CapacitorHttp → LLM
```

### 2.1 Settings (idea 002)

| Setting | Where stored | Why |
|---|---|---|
| Endpoint URL (with port) | Per device (desktop: `userData/settings.json`; Pocket: on-device storage) | Per device: a LAN address on one machine may not exist on another synced device |
| Protocol: OpenAI-compatible (default) / Anthropic-compatible, an explicit choice | Per device | Explicit choice; auto-detection is fragile |
| API key | Desktop: `userData/secrets.json` via existing `secret:set` (`safeStorage`). Pocket: on-device app storage, outside the library | Never in the synced library (Neo's own rule) |
| Default model (used when the book's model isn't on this device's endpoint) | Per device | Each device may serve different models (decision) |
| Max context: a total cap on one request, everything included | Per device | Default is the smaller of 256K and what the model reports, when the endpoint reports it (decision) |
| Scan interval (default 15 min) | `library.json` | A writing preference, so it follows the writer |
| Model | Per book, in `ai.json` | As requested (idea 003). If it isn't on this device's endpoint, the device's default model is used and Core shows a quiet line saying so, never a popup |

All connection settings are **per device** (decision): each device is set up once, like the cover-art key. Plain `http://` is allowed **only for private addresses** (192.168.x, 10.x, 172.16–31.x, `.local`, Tailscale); public endpoints must be `https://`.

Options gets an **AI** section: the fields above plus **Test connection**, which also loads the model list (for the default model dropdown) and reports how many models it found. The whole feature is one new `FEATURES` entry `ai` (off by default, `pocket: true`). While it's off, Neo looks exactly as it does today, and the connection settings show only while it's on.

### 2.2 Client (`ai-client.js`: main process on the desktop, the bridge on Pocket)

- `listModels()`: `GET {base}/v1/models` (both formats support it). Cached briefly, like `openaiCatalog`.
- `complete({ system, sections, asks, model })`: OpenAI → `POST /v1/chat/completions`; Anthropic → `POST /v1/messages`. Ask for JSON output (`response_format: json_schema` where the server supports it; otherwise a strict JSON instruction plus a tolerant parser and one retry).
- **Queue:** a single main-process queue with at most 4 requests in flight (configurable later), with priorities: user-clicked > background. Requests for a closed book are cancelled (`AbortController`).
- **Progress and failures** show only as a status line inside the AI tab, never on the writing page and never as a popup. A failed scan retries at the next timer. Errors also go into `neo-errors.log`.

### 2.3 Prompt builder (shared by every feature)

Every request about the manuscript is built from labeled sections, always in this order:

1. **System:** Neo's role and the task instructions (the "asks").
2. `<core>`: POV (+ character), tense, genre, style of writing (idea 003).
3. `<author_instructions>`: "Your instructions", the custom prompt (idea 005), now part of the Core section.
4. `<outline>`: the outline (whole book, or the relevant chapter's cards).
5. `<notes>`: the book's notes page and the relevant chapter's notes page.
6. `<known>`: already-known characters or locations, for incremental runs (ideas 004 and 006).
7. `<manuscript>`: the text itself, with paragraph ids so answers can point back.

**Context cap (general rule):** budget = max context − reserved output (for example 4K) − fixed sections. Token count is **estimated** (characters ÷ 4, a little conservative) with no new dependency; if the server exposes a tokenize endpoint (llama.cpp does), use it. When over budget, trim in this order: manuscript text first (keep whole paragraphs), then notes, then outline. Core and the custom prompt are never trimmed.

**Initial-read selection** (decision; Core detection when the book is bigger than the cap): send the opening chapters plus even samples from across the book, as whole paragraphs, up to the cap. Characters and Locations still read everything, in batches.

### 2.4 The background scan (general rules + decisions)

- **One background scan** (`app/ai-scan.js`) covers all the text-reading sections: Characters, Locations, Ideas and Things to consider. Every **15 minutes** (configurable), and **only if something changed** since the scan mark, it sends the changed paragraphs once and asks for all four results in that one call. It never fires mid-keystroke, and results land quietly in the AI tab.
- The section buttons (Detect characters, and so on) run a scan right away. Nothing automatic ever shows a popup or notification.
- **Only the device the book is open and being written on scans** (decision). The AI sidecar is **merged entry by entry on read**, so anything found on either device survives a sync.
- **Combined calls:** this is the "one call per text, many asks" rule: one request whose `asks` list several tasks. The response is a single JSON object with a key per task. If a small local model handles multi-task prompts badly, a setting can split them back into separate calls.
- **Chunk size:** enough whole paragraphs to be meaningful (for example ≥ 300 words) and never more than the context budget.

### 2.5 Scan marks: change tracking for incremental detection (ideas 004/006)

Neo's snapshots are per chapter and automatic ones expire after 30 days, so on their own they can't answer "which paragraphs changed since the last detection". The proposal:

- Keep a **scan mark** (decision; term in the [glossary](glossary.md)) in `ai.json`: for each chapter, the fingerprints (hashes of normalized text) of its paragraphs at the last scan. It is private to the AI features and is not a Neo snapshot, so it doesn't appear in the Darlings list.
- On the next run (automatic or from the button), diff the current paragraphs against the scan mark, then send only new or changed paragraphs (with one paragraph of surrounding context) plus the known entities. Then move the mark forward.
- Because Characters and Locations now also run on the scheduler, the scan mark is also how the scheduler knows which text is new.

### 2.6 Storage per book: `ai.json` sidecar

```json
{
  "version": 1,
  "model": "qwen3-32b",
  "core": { "pov": "third", "povCharacter": "Juliette", "tense": "past", "genre": "Science fiction",
            "style": "…", "detectedAt": "…", "editedByUser": ["genre"] },
  "customPrompt": "…",
  "characters": { "items": [{ "id": "c1", "name": "…", "otherNames": [], "personality": "…", "firstAppearance": "ch-…",
                             "editedAt": null, "updatedAt": "…", "suggestion": null, "conflict": false, "gone": false }],
                  "scanMark": {…}, "scannedAt": "…" },
  "locations":  { "items": [...], "scanMark": {…}, "scannedAt": "…" },
  "creative":   { "ideas": [...], "considerations": [...], "updatedAt": "…" }
}
```

It is written through the existing `json:write`, only when something changed (sync-safe). It is plain JSON, so it follows Neo's "books are plain files" rule. When a sync brings in another device's copy, the two are merged entry by entry (by id; edited entries and pins win), not last-write-wins. Every entry therefore needs a stable id and an edit time, and the file goes through `writeFileDurable` and `libName()` like the book's other files. See [ADR 0001](adr/0001-ai-data-syncs-with-the-book.md).

### 2.7 One AI tab with sections (decision)

To avoid nine tabs, there is **one new manuscript tab, "AI"**, after Darlings. Inside it are sections, which the earlier idea files describe as separate tabs:

| Section | Idea | Behaviour |
|---|---|---|
| Core | 003 + 005 | Form: POV (first/second/third, or **Mixed** with a list of POV characters), tense, genre (free text with suggestions), style of writing, model dropdown, and a **Your instructions** box. POV, tense, genre and style are filled in one background call on first open; after that only Refresh changes style, and it asks before replacing edited text. |
| Characters | 004 | Detect button, list on the left with the detail on the right. An entry shows name, other names, personality, first appearance (chapter). |
| Locations | 006 | Same component as Characters. An entry shows name, description, chapters it appears in. |
| Creative | 007 | "Get things moving". Ideas read the changed paragraphs plus their chapter; Things to consider use Core, Notes and Outline as the whole-book view. A caret beside the button chooses what changed or the whole book (2026-12-15). New items join the lists and never clear them; dismissed ones don't come back. |

Implementation: a new `app/ai-tab.js` adds one tab element to `#tabs`, **last, after Darlings**, so it joins the ⌥⌘←/→ order (`TAB_ORDER`), and extends `switchTab`. Sections are a small row of names at the top of the tab, styled like the bottom tab bar (decision). Characters and Locations share one **entity section** component. Strings go through `t()`.

**Duplicates and conflicts** (decision): after the parallel batches of a scan, one short **merge call** (names and other names only, no prose) groups entries for the same character or location. Entries that still share a name, or describe the same one differently, get a **conflict mark (‼️)**. The author resolves it (merge, split or edit); a scan never resolves it alone. The author can also merge entries by hand and delete them.

**Entities that leave the text** (decision) stay in the list, marked "no longer in the text". Only the author deletes them.

**Editing AI results** (decision): entries are editable. An entry the writer has edited is never overwritten; a later scan puts its new findings under it as a suggestion the writer can accept. The same applies to Core values.

**Screenplays** (decision): the AI tab doesn't show on a script for now. Scripts may get their own, different AI sections later, so the tab's section list is chosen per book format rather than hard-coded.

## 3. Phased build

Each phase ends usable and tested. New code lives in new files (`ai.js`, `app/ai-*.js`, `scripts/ai*.test.js`) to keep merges from Hugh's upstream easy.

1. **Foundation (desktop):** the `ai` feature flag, the Options AI section, secrets, `ai-client.js` for both formats, model discovery, Test connection, queue, token estimate, prompt builder with context cap. Tests use a tiny fake LLM server in `scripts/`.
2. **AI tab + Core section:** the one AI tab with its section switcher (hidden on scripts), `ai.json`, background first-open detection (POV, tense, genre, style), model dropdown, Refresh, Your instructions, edits respected.
3. **Characters section:** entity component, scan mark, first full run in batches with 4 concurrent requests, the merge call and conflict marks, manual merge and delete, "no longer in the text", incremental runs, suggestions under edited entries.
4. **Locations section:** reuse of phase 3 with location prompts and fields.
5. **Background scan + Creative section:** the 15-minute scan, one combined call feeding Characters, Locations and Creative, sidecar merge on read.
6. **Pocket:** the client inside `pocket-bridge.js` with `CapacitorHttp`, per-device settings and key on the phone, plain HTTP allowed for private addresses only (iOS ATS / Local Network, Android cleartext config), Options on Pocket, `npm run test:pocket`.
7. **Polish:** themes (Night, Paper, Light), keyboard access, translations, e2e tests (`scripts/ai.e2e.js`), docs in `AGENTS.md`.

## 4. Risks

- **Local model quality:** small models may give inconsistent JSON or weak multi-task answers. Mitigation: tolerant parsing, one retry, and the option to split calls.
- **Context reality:** a 256K default exceeds what many local servers are actually started with (for example Ollama's default context is much smaller). Requests will fail or be silently truncated if the server's real context is smaller. Mitigation: Test connection warns when it can read the server's limit.
- **Pocket and a LAN model:** the phone has to reach the endpoint (same Wi-Fi, or a tunnel). iOS asks for Local Network permission and blocks plain `http://` unless allowed in the app's settings (App Transport Security); Android needs cleartext traffic allowed for LAN addresses. Key storage on the phone has no `safeStorage` equivalent without adding a plugin.
- **Upstream drift:** a big fork of an actively developed app. Mitigation: isolated files and minimal edits to existing ones.
- **Neo's philosophy** (`CONTRIBUTING.md`) discourages panels and prompts. Decision: a private fork for now, but following Neo's rules (one feature switch, `t()`, no new dependencies) so upstreaming stays possible.

## 5. Decisions

### Settled (Behnam, 2026-12-13)

- Private fork for now, following Neo's rules (feature switch, `t()`, no new dependencies) so upstreaming stays possible.
- One `ai` feature switch, off by default; connection settings show only while it's on.
- **Pocket (phone app) is in scope.**
- A book's AI data lives in one sidecar, `ai.json`, in the book folder.
- **One AI tab with sections** (Core with Your instructions, Characters, Locations, Creative).
- **Characters and Locations can also run automatically** with the scheduler, besides their buttons. Creative runs automatically.
- Change tracking is a private **scan mark** of paragraph fingerprints, not a Neo snapshot.
- **No AI tab on scripts for now**; scripts may get their own AI sections later.
- Max context is a total cap on one request; default is the smaller of 256K and what the model reports.
- AI results are editable; edited entries are never overwritten, and new findings come as suggestions.
- Terms are kept in `ideas/glossary.md`.
- The custom prompt is per book.

Round 2:

- Connection settings (endpoint, format, key, default model, max context) are per device; the key is encrypted.
- Plain `http://` only for private addresses; public endpoints need `https://`.
- One background scan every 15 minutes for Characters, Locations, Ideas and Things to consider, only when something changed. Section buttons scan right away.
- Only the device being written on scans; the sidecar is merged entry by entry on read.
- Book's model missing on this device → use the device's default model, with a quiet line in Core.
- AI tab goes last, after Darlings; sections are a row of names styled like the tab bar.
- Long books: Core reads the opening chapters plus even samples; Characters and Locations read everything in batches.
- Style of writing fills on first open in the same call; Refresh asks before replacing edits.
- Genre is free text with suggestions; POV has a "Mixed" choice listing POV characters.
- Creative: Ideas read the changed paragraphs plus their chapter; Things to consider use Core, Notes and Outline. Pin and dismiss; scans add and never clear (changed 2026-12-15); dismissed ones don't return.
- Character: name, other names, personality, first appearance. Location: name, description, chapters.

Round 3:

- Protocol is an explicit choice, defaulting to OpenAI-compatible; Test connection also loads the model list.
- Duplicates: one short merge call after the batches; leftover duplicates or contradictions get a conflict mark (‼️) for the author. Manual merge too.
- An entity that leaves the text stays, marked "no longer in the text"; only the author deletes it.
- Progress and failures show only as a status line in the AI tab; a failed scan retries at the next timer.

Final:

- Section order in the AI tab: Core, Characters, Locations, Creative (recommendation taken when Behnam approved implementation).
