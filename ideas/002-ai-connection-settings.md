# 002: AI connection settings in Options

Status: idea, 2026-12-13

## The idea

Add a generic setting in Neo's Options for connecting the new AI tooling to a model. The first version uses **local AI only**: a model running on the same machine or on the local network.

The settings are:

- **API endpoint**: an Anthropic-compatible or OpenAI-compatible URL, with an optional port (for example a server on the LAN, such as `http://192.168.1.20:11434`).
- **API key**: the key used to authenticate with that endpoint.
- **Max context**: the largest context window, in tokens, to send to the model. Defaults to 256K, and the user can change it. This caps **every** request that sends text to the LLM, for any action (a general rule, see [README](README.md#general-rules)).
- **Send interval** (likely here): how often text written so far is sent to the AI, for example on every paragraph or every 15 minutes (see [README general rules](README.md#general-rules)).

All AI features (see [001](001-ai-in-manuscript-tabs.md)) would use this one connection.

## Where it would live

Neo's Options window is NEO → Options… on the Mac, or File → Options… on other platforms. It is implemented in `app/options.js`, and features are listed in `FEATURES` in `app/core.js`.

## Open questions

- How does the user choose between Anthropic and OpenAI formats: an explicit setting, or detection from the endpoint?
- ~~Should there be a model name field?~~ Resolved: the model is picked per manuscript on the Core tab, from a list discovered from the endpoint (see [003](003-core-tab.md)).
- Should there be a "test connection" button?
- Where should the API key be stored: the library settings or the OS keychain?
