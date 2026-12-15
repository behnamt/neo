# Ideas

Behnam's notes for extending Neo with AI capabilities. These are ideas only, not specs or implementation plans. One file per idea; shared vocabulary lives in `glossary.md`.

## General rules

These apply to every AI feature.

- **Context cap:** whenever text is sent to the LLM, for any action, it is capped by the **max context** setting in Options (see [002](002-ai-connection-settings.md)). The default is 256K tokens.
- **Core in every prompt:** every AI call that works with the manuscript's text includes the Core values (see [003](003-core-tab.md)) and the custom prompt (see [005](005-custom-prompts-tab.md)).
- **No sending on every keystroke:** AI calls that work on text as it's being written are not sent while the author types. They are sent at a configurable interval, **on every paragraph or every 15 minutes**, for example. Chunks should be neither too small nor so big that they exceed the max context.
- **One call per text, many asks:** when several features need the **same piece of text** for different purposes (for example character extraction, Ideas and Things to consider), they are batched into **one LLM call** that sends that text once and asks for all the results together.
- **Notes and Outline as separate context:** the existing **Notes** and **Outline** tabs are also sent to the LLM for the purposes above, each in **its own clearly labeled section** of the prompt, never mixed into the manuscript text. The LLM should be able to tell "this is the outline of this chapter/book" and "these are the author's notes" apart from the prose. They count against the max context too.
- **Match Neo's look:** every new tab, setting and control follows Neo's existing theme and design (`styles.css`, the current tab bar, the Options window), so the AI features feel native and not bolted on.

## Index

- [PLAN](PLAN.md): implementation plan and decisions needed
- [Glossary](glossary.md): terms used across these notes
- [001: AI tooling in the manuscript tabs](001-ai-in-manuscript-tabs.md)
- [002: AI connection settings in Options](002-ai-connection-settings.md)
- [003: Core tab (POV, tense, genre)](003-core-tab.md)
- [004: Characters tab](004-characters-tab.md)
- [005: Custom Prompts tab](005-custom-prompts-tab.md)
- [006: Locations tab](006-locations-tab.md)
- [007: Creative tab](007-creative-tab.md)

## Decisions (grilling round 1, 2026-12-13)

- **Private fork**, but it keeps Neo's rules (a feature switch, `t()` for every string, no new dependencies) so it could go upstream later.
- **One feature switch**, `ai` in `FEATURES`, off for a new library. With it off, Neo looks as it does today.
- **Desktop and Pocket** both get the AI features.
- **One AI tab** with AI sections (Core, Characters, Locations, Creative), instead of one tab per feature. Custom Prompts becomes the "Your instructions" box in Core.
- **AI data lives in one sidecar** in the book folder, so it syncs with the book.
- **Every task may run automatically**, including Characters and Locations; their buttons run a scan right away. Nothing automatic ever shows a popup or notification.
- **Scan mark**, not Neo snapshots, records what was last read (paragraph fingerprints in the sidecar).
- **Prose books only**: the AI tab doesn't show on a screenplay for now. Scripts may later get different AI sections.
- **Max context** caps the whole request; the default is the smaller of 256K and what the model reports.
- **AI results are editable**, and an entry the author edited is never overwritten by a scan; new findings come as a suggestion to accept.
- Terms stay in `ideas/glossary.md`.

## Decisions (grilling round 2, 2026-12-13)

- **Connection settings are per device** (endpoint, protocol, encrypted key, max context, default model), never in the library.
- **Pocket may use plain `http://` only for private addresses** (192.168.x, 10.x, `.local`, Tailscale), through Capacitor's built-in native HTTP. Public endpoints must be `https://`.
- **One background scan** feeds Characters, Locations, Ideas and Things to consider, every 15 minutes and only when something changed. Section buttons run it right away.
- **Only the device the book is being written on scans.** The AI sidecar is merged entry by entry on read, so findings from either device are kept.
- **Book model missing on this device:** use the device's default model, with a quiet line in Core. No popup.
- **AI tab is last**, after Darlings, in the arrow-key tab order. Sections are a row of names at the top styled like the bottom tab bar. Characters and Locations: list left, detail right.
- **First Core fill on a long book** sends the opening chapters plus even samples up to the cap. Characters and Locations read everything, in batches.
- **Style of writing** fills in on first open in the same call as POV, tense and genre. Later only Refresh changes it, and it asks before replacing hand edits.
- **Genre** is free text with suggestions. **POV** has a "Mixed" choice listing the POV characters.
- **Creative reads** the changed paragraphs plus their chapter; Things to consider also uses Core, Notes and Outline. Items can be pinned or dismissed, and dismissed ones don't return. (A scan used to replace unpinned items; changed 2026-12-15, below.)
- **Character entry:** name, other names, personality, first appearance. **Location entry:** name, description, chapters it appears in.

## Decisions (grilling round 3, 2026-12-13)

- **Protocol is an explicit choice** in the connection settings, defaulting to OpenAI-compatible, with a **Test connection** button that also loads the model list.
- **Duplicates:** after the parallel batches, one short merge call (names and other names only, no prose) groups the same character. Entries that share a name, or describe the same character with different personalities, get a **conflict mark (‼️)** for the author to resolve. The author can also merge entries by hand.
- **A character or location that leaves the text** stays, marked "no longer in the text"; only the author deletes it.
- **Progress and failures** show only as a status line inside the AI tab, never on the writing page or as a popup. A failed scan retries at the next timer.

## Decisions (after trying it, 2026-12-15)

- **Get things moving has a caret** to choose what it reads: **what changed since the last read** (the button's own choice) or **the whole book**, sampled when it doesn't fit the max context. Changed pages go with the rest of their chapter; if nothing changed, it reads the chapter the author is in.
- **A scan never clears Ideas or Things to consider.** New items join the top of the lists, from the button and the background scan alike. Only the author removes one (Dismiss). A pin keeps an item above the rest.

- [ADR 0001: AI data syncs with the book](adr/0001-ai-data-syncs-with-the-book.md)
