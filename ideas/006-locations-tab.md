# 006: Locations tab

Status: idea, 2026-12-13

## The idea

Add a new manuscript tab (see [glossary](glossary.md#manuscript-tabs)) called **Locations**. It has **all the same features as the [Characters tab (004)](004-characters-tab.md)**, applied to the places in the manuscript instead of its people:

- A **Detect locations** button at the top. Detection is always manual.
- Below it, the list of locations on the left, with an arrow on each row. Clicking a location shows its description on the right.
- The first run reads the whole manuscript paragraph by paragraph, in batches.
- Later runs only send the paragraphs that changed since the last detection, along with the locations already found. This uses Neo's snapshots, with the same caveats noted in 004.
- Up to 4 concurrent requests to the local AI.
- Core values and the custom prompt go into every prompt, and each request is capped by max context (see [README general rules](README.md#general-rules)).

## Open questions

- Partly answered by the batching rule ([README general rules](README.md#general-rules)): calls that use the same text are combined, so characters and locations would likely share one pass.
- What should a location's entry show on the right instead of "personality": description, atmosphere, which characters appear there, which chapters it's in?
- Should detecting characters and detecting locations share one pass over the text to save AI calls, or stay separate?
- Should the two tabs share one generic "entity detection" implementation?
