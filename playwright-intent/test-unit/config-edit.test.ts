import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { editConfig } from "../src/cli/config-edit";
import { findProvider, GATEWAY, type ModelChoice } from "../src/cli/providers";
import { loadParser, type Parse } from "../src/cli/source";

const parse: Parse =
	loadParser(import.meta.dirname) ??
	(() => {
		throw new Error("Playwright's parser didn't load.");
	})();

const CREATE_PLAYWRIGHT = fs.readFileSync(
	path.join(
		import.meta.dirname,
		"../test-e2e/setups/create-playwright/playwright.config.ts.txt",
	),
	"utf8",
);

const DEFAULT_CHOICE: ModelChoice = {
	provider: GATEWAY,
	model: GATEWAY.defaultModel,
};

function edit(
	code: string,
	file = "playwright.config.ts",
	esm = true,
	model = DEFAULT_CHOICE,
) {
	return editConfig({ code, file, parse, esm, model });
}

test("the config from npm init playwright", () => {
	const result = edit(CREATE_PLAYWRIGHT, "playwright.config.ts", false);

	expect(result.added).toEqual(["intent options", "reporter", ".env loading"]);
	expect(result.manual).toEqual([]);
	expect(result.code).toMatchInlineSnapshot(`
		"import { defineConfig, devices } from '@playwright/test';
		import type { IntentConfig, IntentUseConfig } from 'playwright-intent';
		import { allow, fileStore, refuse } from 'playwright-intent/file-store';
		import fs from 'node:fs';
		import path from 'node:path';

		/**
		 * Read environment variables from file.
		 */
		const envFile = path.join(__dirname, '.env');
		if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

		const intentConfig = {
		  model: 'openai/gpt-6-luna',
		  store: fileStore({ updates: { local: allow(), ci: refuse() } }),
		} satisfies IntentConfig;

		/**
		 * See https://playwright.dev/docs/test-configuration.
		 */
		export default defineConfig<IntentUseConfig>({
		  testDir: './tests',
		  /* Run tests in files in parallel */
		  fullyParallel: true,
		  /* Fail the build on CI if you accidentally left test.only in the source code. */
		  forbidOnly: !!process.env.CI,
		  /* Retry on CI only */
		  retries: process.env.CI ? 2 : 0,
		  /* Opt out of parallel tests on CI. */
		  workers: process.env.CI ? 1 : undefined,
		  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
		  reporter: [['html'], ['playwright-intent/reporter', intentConfig]],
		  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
		  use: {
		    intentConfig,
		    /* Base URL to use in actions like \`await page.goto('')\`. */
		    // baseURL: 'http://localhost:3000',

		    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
		    trace: 'on-first-retry',
		  },

		  /* Configure projects for major browsers */
		  projects: [
		    {
		      name: 'chromium',
		      use: { ...devices['Desktop Chrome'] },
		    },

		    {
		      name: 'firefox',
		      use: { ...devices['Desktop Firefox'] },
		    },

		    {
		      name: 'webkit',
		      use: { ...devices['Desktop Safari'] },
		    },

		    /* Test against mobile viewports. */
		    // {
		    //   name: 'Mobile Chrome',
		    //   use: { ...devices['Pixel 5'] },
		    // },
		    // {
		    //   name: 'Mobile Safari',
		    //   use: { ...devices['iPhone 12'] },
		    // },

		    /* Test against branded browsers. */
		    // {
		    //   name: 'Microsoft Edge',
		    //   use: { ...devices['Desktop Edge'], channel: 'msedge' },
		    // },
		    // {
		    //   name: 'Google Chrome',
		    //   use: { ...devices['Desktop Chrome'], channel: 'chrome' },
		    // },
		  ],

		  /* Run your local dev server before starting the tests */
		  // webServer: {
		  //   command: 'npm run start',
		  //   url: 'http://localhost:3000',
		  //   reuseExistingServer: !process.env.CI,
		  // },
		});
		"
	`);
});

test("a tab-indented ESM config with double quotes", () => {
	const result = edit(`import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
	testDir: "./tests",
	reporter: [["list"], ["html", { open: "never" }]],
	use: { baseURL: "http://localhost:3000" },
});
`);

	expect(result.code).toMatchInlineSnapshot(`
		"import { defineConfig, devices } from "@playwright/test";
		import type { IntentConfig, IntentUseConfig } from "playwright-intent";
		import { allow, fileStore, refuse } from "playwright-intent/file-store";
		import fs from "node:fs";
		import path from "node:path";

		const envFile = path.join(import.meta.dirname, ".env");
		if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

		const intentConfig = {
			model: "openai/gpt-6-luna",
			store: fileStore({ updates: { local: allow(), ci: refuse() } }),
		} satisfies IntentConfig;

		export default defineConfig<IntentUseConfig>({
			testDir: "./tests",
			reporter: [["list"], ["html", { open: "never" }], ["playwright-intent/reporter", intentConfig]],
			use: { intentConfig, baseURL: "http://localhost:3000" },
		});
		"
	`);
});

test("a config without reporter or use", () => {
	const result = edit(`import { defineConfig } from "@playwright/test";

export default defineConfig({
	testDir: "./tests",
	retries: 1
});
`);

	expect(result.code).toMatchInlineSnapshot(`
		"import { defineConfig } from "@playwright/test";
		import type { IntentConfig, IntentUseConfig } from "playwright-intent";
		import { allow, fileStore, refuse } from "playwright-intent/file-store";
		import fs from "node:fs";
		import path from "node:path";

		const envFile = path.join(import.meta.dirname, ".env");
		if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

		const intentConfig = {
			model: "openai/gpt-6-luna",
			store: fileStore({ updates: { local: allow(), ci: refuse() } }),
		} satisfies IntentConfig;

		export default defineConfig<IntentUseConfig>({
			testDir: "./tests",
			retries: 1,
			reporter: [["list"], ["playwright-intent/reporter", intentConfig]],
			use: { intentConfig }
		});
		"
	`);
});

test("an empty config", () => {
	expect(
		edit(
			`import { defineConfig } from '@playwright/test'\n\nexport default defineConfig({})\n`,
		).code,
	).toMatchInlineSnapshot(`
		"import { defineConfig } from '@playwright/test'
		import type { IntentConfig, IntentUseConfig } from 'playwright-intent'
		import { allow, fileStore, refuse } from 'playwright-intent/file-store'
		import fs from 'node:fs'
		import path from 'node:path'

		const envFile = path.join(import.meta.dirname, '.env')
		if (fs.existsSync(envFile)) process.loadEnvFile(envFile)

		const intentConfig = {
			model: 'openai/gpt-6-luna',
			store: fileStore({ updates: { local: allow(), ci: refuse() } }),
		} satisfies IntentConfig

		export default defineConfig<IntentUseConfig>({
			reporter: [['list'], ['playwright-intent/reporter', intentConfig]],
			use: { intentConfig },
		})
		"
	`);
});

test("custom options keep their type", () => {
	const result = edit(`import { defineConfig } from "@playwright/test";
import type { TestOptions } from "./tests/fixtures";

export default defineConfig<TestOptions>({
	use: { user: "ada" },
});
`);

	expect(result.code).toContain("defineConfig<TestOptions & IntentUseConfig>(");
});

test("a typed config object", () => {
	const result =
		edit(`import type { PlaywrightTestConfig } from "@playwright/test";

const config: PlaywrightTestConfig = {
	use: { trace: "on" },
};

export default config;
`);

	expect(result.code).toMatchInlineSnapshot(`
		"import type { PlaywrightTestConfig } from "@playwright/test";
		import type { IntentConfig, IntentUseConfig } from "playwright-intent";
		import { allow, fileStore, refuse } from "playwright-intent/file-store";
		import fs from "node:fs";
		import path from "node:path";

		const envFile = path.join(import.meta.dirname, ".env");
		if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

		const intentConfig = {
			model: "openai/gpt-6-luna",
			store: fileStore({ updates: { local: allow(), ci: refuse() } }),
		} satisfies IntentConfig;

		const config: PlaywrightTestConfig<IntentUseConfig> = {
			use: { intentConfig, trace: "on" },
			reporter: [["list"], ["playwright-intent/reporter", intentConfig]],
		};

		export default config;
		"
	`);
});

test("a CommonJS config", () => {
	const result = edit(
		`// @ts-check
const { defineConfig } = require("@playwright/test");

module.exports = defineConfig({
	reporter: "dot",
});
`,
		"playwright.config.js",
		false,
	);

	expect(result.code).toMatchInlineSnapshot(`
		"// @ts-check
		const { defineConfig } = require("@playwright/test");
		const { allow, fileStore, refuse } = require("playwright-intent/file-store");
		const fs = require("node:fs");
		const path = require("node:path");

		const envFile = path.join(__dirname, ".env");
		if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

		/** @type {import("playwright-intent").IntentConfig} */
		const intentConfig = {
			model: "openai/gpt-6-luna",
			store: fileStore({ updates: { local: allow(), ci: refuse() } }),
		};

		module.exports = defineConfig({
			reporter: [["dot"], ["playwright-intent/reporter", intentConfig]],
			use: { intentConfig },
		});
		"
	`);
});

test("a reporter that isn't a literal is left for the user", () => {
	const result = edit(`import { defineConfig } from "@playwright/test";

export default defineConfig({
	reporter: process.env.CI ? "github" : "list",
});
`);

	expect(result.added).toEqual(["intent options", ".env loading"]);
	expect(result.manual).toEqual([
		`Add the intent reporter to reporter in playwright.config.ts, next to your own:\n\n  ["playwright-intent/reporter", intentConfig],`,
	]);
});

test("a config that's already set up is left alone", () => {
	const first = edit(CREATE_PLAYWRIGHT, "playwright.config.ts", false).code;
	const second = edit(first, "playwright.config.ts", false);

	expect(second.code).toBe(first);
	expect(second.added).toEqual([]);
	expect(second.manual).toEqual([]);
	expect(second.model).toEqual(DEFAULT_CHOICE);
});

test("a config that already loads .env keeps its own loading", () => {
	const result = edit(`import "dotenv/config";
import { defineConfig } from "@playwright/test";

export default defineConfig({});
`);

	expect(result.added).not.toContain(".env loading");
	expect(result.code).not.toContain("loadEnvFile");
});

test("an existing intent binding gets another name", () => {
	const result = edit(`import { defineConfig } from "@playwright/test";

const intentConfig = "something else";

export default defineConfig({ use: {} });
`);

	expect(result.code).toContain("const intentOptions = {");
	expect(result.code).toContain("use: { intentConfig: intentOptions }");
	expect(result.code).toContain(
		'["playwright-intent/reporter", intentOptions]',
	);
});

test("an exported object that can't be found is left for the user", () => {
	const result = edit(`import { defineConfig } from "@playwright/test";

export default makeConfig();
`);

	expect(result.added).toEqual([]);
	expect(result.code).toContain("makeConfig()");
	expect(result.manual[0]).toContain("add the intent options by hand");
});

test("both a typed config variable and defineConfig get IntentUseConfig", () => {
	const result =
		edit(`import { defineConfig, type PlaywrightTestConfig } from "@playwright/test";

const config: PlaywrightTestConfig = {
	use: { trace: "on" },
};

export default defineConfig(config);
`);

	expect(result.code).toContain(
		"const config: PlaywrightTestConfig<IntentUseConfig> = {",
	);
	expect(result.code).toContain(
		"export default defineConfig<IntentUseConfig>(config);",
	);
	expect(edit(result.code).code).toBe(result.code);
});

test("defineConfig with a satisfies expression is edited", () => {
	const result =
		edit(`import { defineConfig, type PlaywrightTestConfig } from "@playwright/test";

export default defineConfig({
	testDir: "./tests",
} satisfies PlaywrightTestConfig);
`);

	expect(result.added).toEqual(["intent options", "reporter", ".env loading"]);
	expect(result.code).toContain(
		"export default defineConfig<IntentUseConfig>({",
	);
	expect(result.code).toContain(
		"} satisfies PlaywrightTestConfig<IntentUseConfig>);",
	);
});

test("comments inside an empty use block are kept", () => {
	const result = edit(`import { defineConfig } from "@playwright/test";

export default defineConfig({
	use: {
		// baseURL: "http://localhost:3000",
	},
});
`);

	expect(result.code).toContain('		// baseURL: "http://localhost:3000",');
	expect(result.code).toContain("	use: {\n		intentConfig,\n");
});

test("an existing path binding doesn't collide with node:path", () => {
	const result = edit(`import { defineConfig } from "@playwright/test";

const path = "./tests";

export default defineConfig({ testDir: path });
`);

	expect(result.code).toContain('import intentPath from "node:path";');
	expect(result.code).toContain(
		'const envFile = intentPath.join(import.meta.dirname, ".env");',
	);
});

test("a CommonJS config with require inside the config puts imports first", () => {
	const result = edit(
		`const { defineConfig } = require("@playwright/test");
const config = defineConfig({ testDir: require("./helper") });
module.exports = config;
`,
		"playwright.config.js",
		false,
	);

	expect(
		result.code.indexOf('require("playwright-intent/file-store")'),
	).toBeLessThan(result.code.indexOf("const intentConfig = {"));
});

test("comments don't skip edits, and unrelated model keys aren't gateway models", () => {
	const commented = edit(`import { defineConfig } from "@playwright/test";
// playwright-intent/reporter and IntentUseConfig
export default defineConfig({ testDir: "./tests" });
`);
	expect(commented.code).toContain("defineConfig<IntentUseConfig>({");
	expect(commented.code).toContain(
		'["playwright-intent/reporter", intentConfig]',
	);

	const customModel =
		edit(`import { defineConfig, type IntentConfig, type IntentUseConfig } from "playwright-intent";
import { allow, fileStore, refuse } from "playwright-intent/file-store";
import "dotenv/config";

const intentConfig = {
	model: customProvider("gpt"),
	store: fileStore({ updates: { local: allow(), ci: refuse() } }),
} satisfies IntentConfig;

export default defineConfig<IntentUseConfig>({
	metadata: { model: "device-x" },
	reporter: [["list"], ["playwright-intent/reporter", intentConfig]],
	use: { intentConfig },
});
`);
	expect(customModel.model).toBeUndefined();
});

test("a CRLF create-playwright config replaces the commented dotenv block", () => {
	const crlf = CREATE_PLAYWRIGHT.replace(/\n/g, "\r\n");
	const result = edit(crlf, "playwright.config.ts", false);

	expect(result.code).not.toContain("// import dotenv from");
	expect(result.code).toContain("process.loadEnvFile(envFile)");
});

test("a provider's model is imported from its package, and read back", () => {
	const anthropic = findProvider("anthropic");
	if (!anthropic) throw new Error("No anthropic provider.");
	const model = { provider: anthropic, model: "claude-opus-5-5" };
	const config = `import { defineConfig } from "@playwright/test";
import "dotenv/config";

export default defineConfig({ testDir: "./tests" });
`;

	const first = edit(config, "playwright.config.ts", true, model);
	expect(first.code).toContain(
		'import { anthropic } from "@ai-sdk/anthropic";',
	);
	expect(first.code).toContain('model: anthropic("claude-opus-5-5"),');

	const second = edit(first.code);
	expect(second.code).toBe(first.code);
	expect(second.model).toEqual(model);
});

test("a provider import doesn't collide with an existing name", () => {
	const google = findProvider("google");
	if (!google) throw new Error("No google provider.");
	const result = edit(
		`import { defineConfig } from "@playwright/test";
import "dotenv/config";

const google = "https://google.com";

export default defineConfig({ testDir: "./tests" });
`,
		"playwright.config.ts",
		true,
		{ provider: google, model: "gemini-3.1-pro-preview" },
	);

	expect(result.code).toContain(
		'import { google as googleProvider } from "@ai-sdk/google";',
	);
	expect(result.code).toContain(
		'model: googleProvider("gemini-3.1-pro-preview"),',
	);
});
