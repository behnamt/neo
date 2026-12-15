# 007: Creative tab

Status: idea, 2026-12-13

## The idea

Add a new manuscript tab (see [glossary](glossary.md#manuscript-tabs)), working name **Creative**. It holds several sections of AI-generated creative help. The first section is described below; more may follow.

### Section: Get things moving

This section contains lists. Each list has its own **generic prompt**, which is sent to the LLM together with the manuscript text. The results fill the list and are **stored in Neo** with the manuscript.

- **Ideas**: general suggestions from the LLM about the ideas the author is currently writing.
- **Things to consider**: things that haven't been discussed anywhere in the manuscript but would be worth considering.

As with every AI call on the text, Core values and the custom prompt are included, and the request is capped by max context (see [README general rules](README.md#general-rules)).

## Assumptions

- "Stored in NeoAt" is read as "stored in Neo", meaning saved with the manuscript (probably a transcription slip).

## Open questions

- Partly answered by the general rules ([README](README.md#general-rules)): these lists are refreshed at the configurable typing interval (per paragraph or every 15 minutes), batched in one call with other features that use the same text.
- What triggers each list: a button (manual, like Characters), or automatic in the background?
- "What the author is currently typing": is that the current chapter, the text around the cursor, or the whole manuscript?
- Are the prompts fixed, or can the user edit them?
- Can the user dismiss, pin, or act on individual items?
- Is the name "Creative" final, and what other sections are planned?
