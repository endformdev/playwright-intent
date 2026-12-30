---
title: Models
description: Choose where the agent's model comes from, like Vercel AI Gateway, your own OpenAI, Anthropic or Google key, a company cloud, or a self-hosted server.
sidebar:
  order: 2
---

The agent writes steps with the model you set in `model`. It only runs when a step is new or a saved step fails. When a verification returns evidence, the same model evaluates it in a separate request. Judging needs structured JSON output and image support for screenshots.

`model` takes either of these:

- A [Vercel AI Gateway](https://vercel.com/ai-gateway) model id, like `"openai/gpt-6-luna"`.
- A model from any [AI SDK](https://ai-sdk.dev/providers) provider package, like `anthropic("claude-opus-5-5")`.

## Choosing where the model comes from

| You have                                                     | Use                                                              | Set up with                         |
| ------------------------------------------------------------ | ---------------------------------------------------------------- | ----------------------------------- |
| No key yet, or you want to try models from several providers | [Vercel AI Gateway](#vercel-ai-gateway)                          | `npx playwright-intent init`        |
| An OpenAI, Anthropic or Google API key                       | [That provider's package](#openai-anthropic-and-google)          | `init --provider <name>`, see below |
| Models in your company's AWS, Azure or Google Cloud account  | [Bedrock, Azure OpenAI or Vertex AI](#company-cloud-accounts)    | By hand                             |
| An OpenRouter account                                        | [OpenRouter](#openrouter)                                        | By hand                             |
| LiteLLM, Ollama, vLLM or a company proxy                     | [An OpenAI-compatible provider](#self-hosted-models-and-proxies) | By hand                             |

In a terminal, `init` asks which provider to use. When an agent or a script runs it, it takes `--provider`, or the first provider whose key it finds in the environment or `.env`, or the Gateway. See [Setup](setup.md).

## What the model needs

- **Tool calling.** The agent only works through tools: it runs Playwright code with `run`, and ends with `finish` or `fail`.
- **Images in tool results.** `look` returns a screenshot of the page. For a model that can't read images, set `screenshots: false` in the intent options. The agent still reads the page's ARIA snapshot and test ids after every action.
- **Skill at writing Playwright.** Small models call the tools correctly but write weaker steps, so review what they save.

Every tool call acts on the same live page, so the agent wants to see what each one did before it decides the next. It asks OpenAI and Anthropic models for one call per turn. Other providers, like Google, can still make several calls in one turn, and the agent handles those like this:

- The calls run one at a time, in the order the model wrote them.
- Once a `run` fails, the turn's later `run` calls are skipped, because they were written for a page that isn't there.
- A call that ends the task is ignored when it comes with other calls, and the model is asked to make it again on its own.

## Models we've tried

| Model                                           | What we've seen                                          |
| ----------------------------------------------- | -------------------------------------------------------- |
| `openai/gpt-6-luna`                             | The default, used in most of our trials                  |
| `anthropic/claude-opus-5.5` (`claude-opus-5-5`) | Wrote working steps for a three-step test in a trial app |
| `google/gemini-3.1-pro-preview`                 | Wrote working steps for a three-step test in a trial app |

Other models that support tool calling and images should work too. If you try one, tell us how it went in an [issue](https://github.com/endformdev/playwright-intent/issues).

## Vercel AI Gateway

Pass a model id as a string, and set `AI_GATEWAY_API_KEY` in `.env` or your environment. Get a key at [vercel.com/ai-gateway](https://vercel.com/ai-gateway).

```ts
// In the intent options:
model: "anthropic/claude-opus-5.5",
```

Gateway ids are `provider/model`, and can differ from the provider's own naming. Find them in the [model list](https://vercel.com/ai-gateway/models).

## OpenAI, Anthropic and Google

To use your own key with one of these, run `init` with the provider, or set it up by hand:

```bash
npx playwright-intent@latest init --provider anthropic
```

| Provider  | Package             | Model                              | Key                            |
| --------- | ------------------- | ---------------------------------- | ------------------------------ |
| OpenAI    | `@ai-sdk/openai`    | `openai("gpt-6-luna")`             | `OPENAI_API_KEY`               |
| Anthropic | `@ai-sdk/anthropic` | `anthropic("claude-opus-5-5")`     | `ANTHROPIC_API_KEY`            |
| Google    | `@ai-sdk/google`    | `google("gemini-3.1-pro-preview")` | `GOOGLE_GENERATIVE_AI_API_KEY` |

By hand, install the package as a dev dependency, import the provider, and set its key in `.env` or your environment:

```ts
import { anthropic } from "@ai-sdk/anthropic";

const intentConfig = {
	model: anthropic("claude-opus-5-5"),
	store: fileStore({ updates: { local: allow(), ci: refuse() } }),
} satisfies IntentConfig;
```

Each provider reads its key from the variable in the table. Use the provider's own model ids here, not the Gateway's.

## Company cloud accounts

These providers serve models from your company's own cloud account. Install the package, then pass a model the same way:

| Cloud            | Package                  | Model                              | Credentials                                                                                                                                                                |
| ---------------- | ------------------------ | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Amazon Bedrock   | `@ai-sdk/amazon-bedrock` | `bedrock("<Bedrock model id>")`    | `AWS_REGION`, plus `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`, or a `credentialProvider`                                                                              |
| Azure OpenAI     | `@ai-sdk/azure`          | `azure("<deployment name>")`       | `AZURE_RESOURCE_NAME` and `AZURE_API_KEY`                                                                                                                                  |
| Google Vertex AI | `@ai-sdk/google-vertex`  | `vertex("gemini-3.1-pro-preview")` | `GOOGLE_VERTEX_PROJECT` and `GOOGLE_VERTEX_LOCATION`, with [Application Default Credentials](https://cloud.google.com/docs/authentication/application-default-credentials) |

For Claude on Vertex AI, import `vertexAnthropic` from `@ai-sdk/google-vertex/anthropic`. Each provider's [AI SDK page](https://ai-sdk.dev/providers) lists its other ways to sign in.

## OpenRouter

```ts
import { createOpenRouter } from "@openrouter/ai-sdk-provider";

const openrouter = createOpenRouter({
	apiKey: process.env.OPENROUTER_API_KEY,
});

// In the intent options:
model: openrouter.chat("openai/gpt-6-luna"),
```

## Self-hosted models and proxies

For LiteLLM, Ollama, vLLM or a company proxy, use an OpenAI-compatible provider:

```ts
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

const proxy = createOpenAICompatible({
	name: "proxy",
	baseURL: "http://localhost:4000/v1",
	apiKey: process.env.PROXY_API_KEY,
});

const intentConfig = {
	model: proxy("gpt-6-luna"),
	screenshots: false,
	store: fileStore({ updates: { local: allow(), ci: refuse() } }),
} satisfies IntentConfig;
```

OpenAI-compatible providers send tool results as text, so a screenshot would reach the model as a long base64 string. That's why this example sets `screenshots: false`. If your server accepts images in tool results, set `supportsMultiPartToolContent: true` in `createOpenAICompatible` instead, and leave screenshots on.

Some servers ignore the request to always call a tool. When a reply has no tool call, the agent asks the model to continue with one, which counts as a turn.

## A different model in CI

The options are plain TypeScript, so the model can come from the environment:

```ts
model: process.env.INTENT_MODEL ?? "openai/gpt-6-luna",
```

## Keys in CI

CI needs a key for generation, diagnosis and evidence judgments. Both `ci: refuse()` and `mode: "replay"` still allow judgments. Use `mode: "no-model"` in jobs that must run without a model.

For jobs that need a model, pass your provider's key to the job that runs the tests, under the name the provider reads:

```yaml
- run: npx playwright test
  env:
    ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

When a provider refuses the key, the test fails with the provider's message. For the providers `init` sets up, it also names the variable to check.

## What doesn't work

- Providers that wrap a CLI, like Codex CLI or Claude Code, run their own tools instead of the agent's.
- Subscription plans, like ChatGPT or Claude plans, can't be used yet. Use an API key, or the Gateway.
