---
title: Setup
description: Set up Playwright Intent in an existing Playwright project with one command.
sidebar:
  order: 0
---

`playwright-intent init` sets up Playwright Intent in a Playwright project, including one you've just created with `npm init playwright@latest`:

```bash
npx playwright-intent@latest init
```

`npm init playwright-intent@latest` runs the same command.

## What it changes

- Asks where the agent's model comes from: Vercel AI Gateway, or your own OpenAI, Anthropic or Google key. It marks the ones whose key it finds in the environment or `.env`. See [Choosing a provider](#choosing-a-provider).
- Installs `playwright-intent`, and the provider's AI SDK package if you chose one.
- Adds the intent options to `playwright.config.ts`, passes them to `use.intentConfig` and to the reporter, and loads `.env` from the config's folder with Node's `process.loadEnvFile`. The rest of the config stays as it is.
- Switches every import of `test` from `@playwright/test` to `playwright-intent`. `playwright-intent` re-exports everything from Playwright, so tests that don't use the `intent` fixture work as before.
- Adds `.env` to `.gitignore`.

When it's done, it lists what it changed and anything left for you, like adding the provider's key to `.env`. If the key is already there, it checks that the provider accepts it and has the model, without generating anything. If the repository has a `.vscode` folder, it also says how to recommend the [VS Code extension](editor-support.md). Running it again only does what's still missing, so it also checks a setup.

It reads the config and tests with the parser Playwright itself uses. If that can't be loaded, it still installs `playwright-intent` and updates `.gitignore`, and lists the config and the files to change under what's left for you.

## Choosing a provider

| Provider    | What `init` writes                        | Key it checks                  |
| ----------- | ----------------------------------------- | ------------------------------ |
| `gateway`   | `model: "openai/gpt-6-luna"`              | `AI_GATEWAY_API_KEY`           |
| `openai`    | `model: openai("gpt-6-luna")`             | `OPENAI_API_KEY`               |
| `anthropic` | `model: anthropic("claude-opus-5-5")`     | `ANTHROPIC_API_KEY`            |
| `google`    | `model: google("gemini-3.1-pro-preview")` | `GOOGLE_GENERATIVE_AI_API_KEY` |

In a terminal, it asks which provider and which model to use. For the others, like Amazon Bedrock, Azure OpenAI, OpenRouter or a self-hosted model, choose `gateway`, which installs no provider package, then change `model` by hand as [Models](models.md) shows.

When the config already has intent options, `init` leaves the model alone, and only checks the key for it.

## Fixtures

Suites keep their own fixtures. In a fixtures file built with `base.extend`, only the import changes, and the tests that import from that file are left alone. Layered fixtures and `mergeTests` work the same way, because every file that starts from Playwright's `test` starts from `playwright-intent`'s instead.

Two cases are left for you:

- If a fixture or option is already called `intent` or `intentConfig`, `init` stops before writing anything, and names the file and line. Rename it, then run `init` again.
- If tests take `test` from a package, like a shared one in a monorepo, that package needs the change. Or extend its `test` where you import it, with `createIntentTest(base)` from `playwright-intent`.

Component tests aren't changed.

## Running it from an agent or a script

`init` only asks questions in a terminal. When a coding agent or a script runs it, it uses the defaults and never waits for input. If it can't choose safely, like between two configs, it stops without changing anything and prints the command to run next.

The key is never an option. `init` reads the provider's key from the environment or `.env`, so it stays out of transcripts and shell history. Without `--provider`, it uses the first provider whose key it finds, or the Gateway if there's none.

| Option            | Description                                                                            |
| ----------------- | -------------------------------------------------------------------------------------- |
| `--config <path>` | The Playwright config to set up, when there's more than one                            |
| `--provider <id>` | Where the model comes from: `gateway`, `openai`, `anthropic` or `google`               |
| `--model <id>`    | The model, in the provider's own naming. Each provider's default is in the table above |
| `--dry-run`       | Lists the changes, and writes nothing                                                  |
| `--no-install`    | Prints the install command instead of running it                                       |
| `--no-rewrite`    | Leaves imports in test files alone                                                     |
| `--yes`           | Doesn't ask questions, even in a terminal                                              |
