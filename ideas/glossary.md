# Glossary

## Manuscript tabs

The four tabs shown when a manuscript on the shelf is opened: **Manuscript**, **Notes**, **Outline**, **Darlings**. Any idea that adds something to one of these is said to live in the "manuscript tabs".

In code: the `#tabs` tablist in the bottom bar (`#bottombar`), made of `div.tab` elements with `data-tab="manuscript" | "notes" | "outline" | "darlings"` in `index.html` (also `pocket/www/index.html`); tab order is `TAB_ORDER` in `app/typing-rules.js`; the active tab is tracked as `currentTab` (see `app/saving.js`, `app/cards.js`).

## AI tab

One new manuscript tab that holds every AI feature for a prose book. It is divided into **AI sections**: Core, Characters, Locations and Creative. It does not appear on a screenplay (scripts may later get their own AI sections). It appears on the desktop and on Pocket, and only while the `ai` feature is on.

## AI section

One part of the AI tab: **Core**, **Characters**, **Locations** or **Creative**. (The former "Custom Prompts" tab is the **Your instructions** box inside Core.)

## Your instructions

The free-text box in Core, written by the author, added to every AI request that works with the book's text. Formerly "custom prompt".

## AI sidecar

The single file in the book folder (working name `ai.json`) that holds a book's AI data: Core values, your instructions, characters, locations, Creative lists and the scan mark. It syncs with the book like its other files.

## Scan mark

The record of what the AI last read: a fingerprint of every paragraph at the last scan, kept in the AI sidecar. The next scan sends only paragraphs whose fingerprint changed. Not a Neo snapshot: it never appears in the Darlings list and is never thinned.

## Max context

The most tokens one AI request may hold in total, counting Core, your instructions, Notes, Outline and the prose. Defaults to the smaller of 256K and what the model reports.

## Background scan

The one AI call that reads the paragraphs changed since the scan mark and asks, in that single call, for characters, locations, Ideas and Things to consider. It runs on a timer (default every 15 minutes, only when something changed) on the device where the book is being written. A section's button runs one right away.

## Default model

The model a device uses when the book's chosen model isn't on that device's endpoint. Part of the device's connection settings.

## Conflict mark (‼️)

The ‼️ shown on a character (or location) entry when the AI found more than one entry with the same name, or the same entity described with different personalities (or descriptions). The author resolves it: merge, split or edit. A scan never resolves it on its own.
