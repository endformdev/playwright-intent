import type { LanguageModel } from "ai";
import type { FailureContextProvider, IntentAgent } from "./agent/agent";
import type { IntentPrompts } from "./agent/prompts";
import { IntentConfigError } from "./errors";
import type { IntentStoreProvider } from "./store/store";

/**
 * How `playwright-intent` runs steps:
 * - `"auto"` (default): replay cached steps, and generate/diagnose/repair
 *   according to the store's `updates` policy.
 * - `"replay"`: replay cached steps only; never start the agent, never write
 *   or delete steps, and skip delivery in the reporter.
 */
export type IntentMode = "auto" | "replay";

export const INTENT_MODE_ENV = "PLAYWRIGHT_INTENT_MODE";

export interface IntentLimits {
	/** Maximum agent turns for one generation or diagnosis. */
	maxTurns: number;
	/** Maximum time for one generation or diagnosis. */
	timeoutMs: number;
}

/**
 * Pass the same object to `use.intent` and to `playwright-intent/reporter`,
 * so tests and the reporter agree on where steps go.
 */
export interface IntentOptions {
	/**
	 * The model the built-in agent writes steps with: a Vercel AI Gateway id
	 * like `"openai/gpt-6-luna"`, or an AI SDK model from a provider package.
	 *
	 * @see https://endform.dev/docs/intent/models
	 */
	model?: LanguageModel;
	/**
	 * Whether the agent can take screenshots of the page. Turn it off for models
	 * that can't read images, and for OpenAI-compatible providers that can't
	 * take images in tool results. The agent still reads the page's ARIA
	 * snapshot. On by default.
	 */
	screenshots?: boolean;
	/**
	 * Replaces the built-in agent, and takes priority over `model`.
	 *
	 * @internal Only for this library's own tests. Not a supported API.
	 */
	agent?: IntentAgent;
	/**
	 * Replaces the built-in agent's instructions. Build on `defaultPrompts` to
	 * add to them. Can't be combined with `agent`.
	 */
	prompts?: Partial<IntentPrompts>;
	/** Where steps are stored, and how the agent's changes to them are kept. */
	store: IntentStoreProvider;
	/**
	 * Execution mode for intent steps (`"auto"` or `"replay"`). Overridden by
	 * the `PLAYWRIGHT_INTENT_MODE` environment variable when set.
	 */
	mode?: IntentMode;
	/** Adds your own text, like failure history, to a diagnosis. */
	context?: FailureContextProvider;
	limits?: Partial<IntentLimits>;
}

/** Pass to `defineConfig<IntentUseOptions>` to type `use.intent`. */
export interface IntentUseOptions {
	intent?: IntentOptions;
}

export const DEFAULT_LIMITS: IntentLimits = {
	maxTurns: 30,
	timeoutMs: 180_000,
};

export const CONFIG_EXAMPLE = `const intent = {
	model,
	store: fileStore({ updates: { local: allow(), ci: refuse() } }),
} satisfies IntentOptions;

export default defineConfig<IntentUseOptions>({
	reporter: [["list"], ["playwright-intent/reporter", intent]],
	use: { intent },
});`;

export type IntentModeSource = "env" | "option" | "default";

/**
 * Resolves the effective execution mode along with where it came from.
 */
export function resolveIntentModeWithSource(
	optionMode?: IntentMode,
	env: NodeJS.ProcessEnv = process.env,
): { mode: IntentMode; source: IntentModeSource } {
	const rawEnv = env[INTENT_MODE_ENV]?.trim();
	if (rawEnv) {
		if (rawEnv === "auto" || rawEnv === "replay") {
			return { mode: rawEnv, source: "env" };
		}
		throw new IntentConfigError(
			`Invalid ${INTENT_MODE_ENV}="${rawEnv}". Expected "auto" or "replay".`,
		);
	}
	if (optionMode !== undefined) {
		if (optionMode === "auto" || optionMode === "replay") {
			return { mode: optionMode, source: "option" };
		}
		throw new IntentConfigError(
			`Invalid use.intent.mode="${String(optionMode)}". Expected "auto" or "replay".`,
		);
	}
	return { mode: "auto", source: "default" };
}

/**
 * Resolves the effective execution mode from `PLAYWRIGHT_INTENT_MODE` (takes
 * precedence) and `use.intent.mode`, defaulting to `"auto"`.
 */
export function resolveIntentMode(
	optionMode?: IntentMode,
	env: NodeJS.ProcessEnv = process.env,
): IntentMode {
	return resolveIntentModeWithSource(optionMode, env).mode;
}

/** `use` is partial in Playwright's types, so `intent` can be left out. */
export function assertIntentOptions(
	options: Partial<IntentOptions> | undefined,
): asserts options is IntentOptions {
	if (!options?.store?.updates) {
		throw new IntentConfigError(
			"Set use.intent.store in playwright.config.ts, and pass the same " +
				"options to the reporter. `npx playwright-intent init` does both for " +
				`you, or add them yourself:\n\n${CONFIG_EXAMPLE}`,
		);
	}
	if (options.agent && options.prompts) {
		throw new IntentConfigError(
			"use.intent.prompts only applies to the built-in agent, so it can't " +
				"be combined with use.intent.agent.",
		);
	}
}
