<h1 align="center">Playwright Intent</h1>

<p align="center">
	<strong>Plain-language Playwright steps, saved as code you can review.</strong>
</p>

<p align="center">
	<a href="https://www.npmjs.com/package/playwright-intent"><img src="https://img.shields.io/npm/v/playwright-intent" alt="npm version" /></a>
	<a href="LICENSE"><img src="https://img.shields.io/npm/l/playwright-intent" alt="license" /></a>
</p>

---

Write Playwright steps in plain language. An agent writes reviewable TypeScript for each step. Later runs replay that code. Verifications that return evidence ask the model for a fresh judgment on every run.

```ts
import { test } from "playwright-intent";

test("checkout", async ({ page, intent }) => {
	await page.goto("/shop");
	await intent.do("add the cheapest shirt to the cart");
	await intent.verify("the cart contains one item");
	await intent.do("check out as {email}", { email: "ada@example.com" });
	await intent.verify("the confirmation message has a friendly tone");
});
```

Use `intent.do` to interact and `intent.verify` to check the result. Both use the test's page by default. Use `intent.on(otherPage).verify("the receipt is visible")` for another tab.

## When does a verification call the model?

The agent prefers a Playwright assertion that runs locally, such as a cart count. For a subjective check like tone, the generated code might instead return the confirmation text. Review the saved `verify-*.ts` file to see what leaves the browser. Returned evidence goes to the configured model even with `refuse()` or `mode: "replay"`. Set `PLAYWRIGHT_INTENT_MODE=no-model` to forbid model calls. Any step that needs one will fail.

## How it works

- **Intent:** the text you pass to `intent.do` or `intent.verify`. Use `{name}` for anything that varies, and pass the values as the second argument.
- **Step:** the TypeScript generated for an intent, saved as a file you can read and review. Changing an intent generates a new step.
- **Agent:** explores the live page and writes the step. It sees your test file and the page it's working on. Runtime placeholder values aren't included in its instructions, but they can reach it through page content once they've been typed or displayed.
- **Store:** where steps live, and whether the agent may change them.

## Upgrading from 0.x

Replace the `ai` fixture with `intent`, change `ai(page)` to `intent.on(page)` and rename `use.intent` to `use.intentConfig`. Use the config types below. Regenerate your steps from scratch in a run that allows updates. The new cache uses `do-` and `verify-` filenames. Old steps are not migrated.

## Quick start

Requires Node 24 and Playwright 1.60 or later. In a Playwright project, run:

```bash
npx playwright-intent@latest init
```

This installs `playwright-intent`, adds its options to `playwright.config.ts`, and switches your tests and fixtures to import `test` from `playwright-intent`. It only asks questions in a terminal, so a coding agent can run it too. See [Setup](docs/setup.md).

The options it adds look like this:

```ts
// playwright.config.ts
import {
	defineConfig,
	type IntentConfig,
	type IntentUseConfig,
} from "playwright-intent";
import { allow, fileStore, refuse } from "playwright-intent/file-store";

const intentConfig = {
	model: "openai/gpt-6-luna",
	store: fileStore({ updates: { local: allow(), ci: refuse() } }),
} satisfies IntentConfig;

export default defineConfig<IntentUseConfig>({
	reporter: [["list"], ["playwright-intent/reporter", intentConfig]],
	use: { intentConfig },
});
```

`init` asks where the model comes from: Vercel AI Gateway, which takes one key for models from every provider, or your own OpenAI, Anthropic or Google key. Bedrock, Azure, Vertex AI, OpenRouter and self-hosted models are set up by hand, as [Models](docs/models.md) shows.

Add the provider's key to `.env`, like `AI_GATEWAY_API_KEY`. Then write a step with `intent.do`, run your tests as usual, and commit the new `.intent` folder.

## Documentation

- [Setup](docs/setup.md): what `playwright-intent init` changes, and running it from an agent
- [Configuration](docs/configuration.md): the options in `playwright.config.ts`
- [Models](docs/models.md): where the model comes from, what it needs, and keys in CI
- [Stores and updates](docs/stores-and-updates.md): where steps live, regenerating them in CI and sharing them through a remote store
- [Prompts](docs/prompts.md): teaching the agent about your app
- [Editor support](docs/editor-support.md): the VS Code extension

## Project status

This is early, and the API may change. See [docs/design.md](docs/design.md) for how it works.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup and releasing.

## License

[Apache-2.0](LICENSE).

Playwright is a trademark of its respective owner. This project is not affiliated with or endorsed by the Playwright project.

---

<p align="center">Built by</p>
<p align="center">
	<a href="https://endform.dev">
		<picture>
			<source media="(prefers-color-scheme: dark)" srcset="docs/assets/endform-logo-dark.svg" />
			<img src="docs/assets/endform-logo.svg" height="24" alt="Endform" />
		</picture>
	</a>
</p>
