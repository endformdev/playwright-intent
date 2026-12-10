---
title: Configuration
description: The options that tell Playwright Intent where steps live and how the agent works.
sidebar:
  order: 1
---

Playwright Intent takes one options object in `playwright.config.ts`.

The intent options go to both `use.intent` and `playwright-intent/reporter`, so tests and the reporter agree on where steps go. Define them once, as in the [quick start](../README.md#quick-start).

| Option        | Description                                                                                                                                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store`       | Required. Where steps live, and how the agent's changes are kept. See [Stores and updates](stores-and-updates.md)                                                                                                 |
| `mode`        | `"auto"` (default) or `"replay"`. `"replay"` runs stored steps only without calling the agent or delivering changes. Overridden by `PLAYWRIGHT_INTENT_MODE`. See [Replay mode](stores-and-updates.md#replay-mode) |
| `model`       | The model that writes steps: a Vercel AI Gateway id, or an [AI SDK](https://ai-sdk.dev) model. See [Models](models.md)                                                                                            |
| `screenshots` | Whether the agent sees screenshots. On by default. Turn it off for models that can't read images. See [Models](models.md#what-the-model-needs)                                                                    |
| `prompts`     | Changes what the built-in agent is told. See [Prompts](prompts.md)                                                                                                                                                |
| `context`     | Adds your own text to a failure diagnosis                                                                                                                                                                         |
| `limits`      | The agent's `maxTurns` and `timeoutMs`                                                                                                                                                                            |
