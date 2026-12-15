# 005: Custom Prompts tab

Status: idea, 2026-12-13

## The idea

Add a new manuscript tab (see [glossary](glossary.md#manuscript-tabs)) called **Custom Prompts**. It holds a single free-text box where the user can type whatever they want.

That text is added to **every AI request that works with the manuscript's text** and sent to the LLM endpoint from [002](002-ai-connection-settings.md). It goes alongside the Core values from [003](003-core-tab.md) (genre, POV, tense).

## Open questions

- Is the custom prompt per manuscript (most likely, since it's a manuscript tab) or global?
- What order are the parts of the prompt assembled in: Core, then the custom prompt, then the task?
- Does the custom prompt count against the max context limit, and should the tab show how many tokens it uses?
