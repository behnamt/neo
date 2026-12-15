# 004: Characters tab

Status: idea, 2026-12-13

## The idea

Add a new manuscript tab (see [glossary](glossary.md#manuscript-tabs)) called **Characters**. It lists every character the AI has found in the manuscript, along with what can be inferred about each one's personality.

### Layout

- At the top: a **Detect characters** button.
- Below it, a two-pane view:
  - **Left:** the list of characters found so far, with an arrow at the end of each row.
  - **Right:** when a character is clicked, that character's personality is shown here.
- The tab is empty until detection has run.

### Detection

- Detection is **always manual**: it only runs when the user opens this tab and clicks **Detect characters**.
- **First run:** the whole manuscript is sent to the AI paragraph by paragraph, in batches, to find all characters and their personalities.
- **Later runs (incremental):** Neo doesn't resend the whole book. It uses Neo's existing snapshot/versioning to record **the point at which characters were last detected**. On the next run (for example a week later), only the **changed paragraphs** since then are sent, **together with the characters already found**, so the AI can update existing characters and add new ones.
- **Batching and concurrency:** paragraphs are sent in batches, with **up to 4 concurrent requests** to the local AI to make it faster.
- Core values (genre, POV, tense) go in every prompt, per [003](003-core-tab.md). Batch size is limited by the max context setting from [002](002-ai-connection-settings.md).

## Notes on Neo's snapshots (from the code)

Snapshots live in `app/saving.js`. A snapshot stores the **chapters that changed**, as whole chapters, along with a fingerprint of every chapter. It is taken with ⌘S, and Neo also takes one automatically at the start of each writing day. Automatic snapshots (`d`, `r`) are removed after 30 days (`SNAP_KEEP_DAYS`), but ⌘S snapshots (`k`) are kept.

This means:

- Snapshots compare **chapters**, not paragraphs, so finding which paragraphs changed needs a paragraph-level diff within each changed chapter.
- An automatic snapshot can disappear after 30 days. The "characters last detected" point may need its own marker or its own kept snapshot, so it can't be thinned away.

## Open questions

- Characters detection is described as manual (button only), but the batching rule in [README general rules](README.md#general-rules) lists character extraction among calls that share one LLM call with Ideas and Things to consider. Does character detection also run automatically on the typing interval, or does it only share a call when the user clicks the button?
- Should the "characters last detected" point be a real Neo snapshot (a new kind that is always kept, shown on the Darlings tab), or a separate private record of paragraph fingerprints?
- How are results from 4 parallel batches merged when they find the same character, for example under a nickname or a last name?
- What happens when a character disappears from the text: removed, or flagged?
- Can the user edit, merge or delete characters, or add their own notes?
- Besides personality, what else should a character entry show: aliases, first appearance, relationships?
