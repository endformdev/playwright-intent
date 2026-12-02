/**
 * The model providers `init` can set up. Any other AI SDK provider works too,
 * but is set up by hand, as the models docs show.
 */
export interface ModelProvider {
	/** What `--provider` takes. */
	id: string;
	/** What messages call it. */
	name: string;
	/** How the question describes it. */
	label: string;
	/**
	 * The AI SDK provider package, with the major version that works with the
	 * `ai` version this library uses. The Gateway needs none, because `ai`
	 * resolves model strings through it.
	 */
	package?: { name: string; range: string; export: string };
	/** The variable the provider reads its key from. */
	keyName: string;
	keyUrl: string;
	/** In the provider's own naming. */
	defaultModel: string;
	/** Checks the key and the model, without generating anything. */
	check(key: string, model: string): Promise<KeyCheck>;
}

/** What's wrong with the key or the model, if anything. */
export type KeyCheck = string | undefined;

/** A provider, and the model to use from it. */
export interface ModelChoice {
	provider: ModelProvider;
	model: string;
}

export const GATEWAY: ModelProvider = {
	id: "gateway",
	name: "Vercel AI Gateway",
	label: "Vercel AI Gateway: one key for models from every provider",
	keyName: "AI_GATEWAY_API_KEY",
	keyUrl: "https://vercel.com/ai-gateway",
	defaultModel: "openai/gpt-6-luna",
	check: checkGatewayKey,
};

export const PROVIDERS: ModelProvider[] = [
	GATEWAY,
	{
		id: "openai",
		name: "OpenAI",
		label: "OpenAI, with an OpenAI API key",
		package: { name: "@ai-sdk/openai", range: "^4", export: "openai" },
		keyName: "OPENAI_API_KEY",
		keyUrl: "https://platform.openai.com/api-keys",
		defaultModel: "gpt-6-luna",
		check: (key, model) =>
			checkModelUrl("OpenAI", "OPENAI_API_KEY", model, {
				url: `https://api.openai.com/v1/models/${encodeURIComponent(model)}`,
				headers: { authorization: `Bearer ${key}` },
			}),
	},
	{
		id: "anthropic",
		name: "Anthropic",
		label: "Anthropic, with an Anthropic API key",
		package: { name: "@ai-sdk/anthropic", range: "^4", export: "anthropic" },
		keyName: "ANTHROPIC_API_KEY",
		keyUrl: "https://platform.claude.com/settings/keys",
		defaultModel: "claude-opus-5-5",
		check: (key, model) =>
			checkModelUrl("Anthropic", "ANTHROPIC_API_KEY", model, {
				url: `https://api.anthropic.com/v1/models/${encodeURIComponent(model)}`,
				headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
			}),
	},
	{
		id: "google",
		name: "Google",
		label: "Google, with a Gemini API key",
		package: { name: "@ai-sdk/google", range: "^4", export: "google" },
		keyName: "GOOGLE_GENERATIVE_AI_API_KEY",
		keyUrl: "https://aistudio.google.com/apikey",
		defaultModel: "gemini-3.1-pro-preview",
		check: (key, model) =>
			checkModelUrl("Google", "GOOGLE_GENERATIVE_AI_API_KEY", model, {
				url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`,
				headers: { "x-goog-api-key": key },
			}),
	},
];

export function findProvider(id: string): ModelProvider | undefined {
	return PROVIDERS.find((provider) => provider.id === id.toLowerCase());
}

/** The provider whose package exports this name, for reading a config. */
export function providerForPackage(name: string): ModelProvider | undefined {
	return PROVIDERS.find((provider) => provider.package?.name === name);
}

/**
 * The provider to use when no one says: the first one with a key in the
 * environment or `.env`, or the Gateway.
 */
export function inferProvider(
	env: Record<string, string | undefined>,
): ModelProvider {
	return PROVIDERS.find((provider) => env[provider.keyName]) ?? GATEWAY;
}

async function checkGatewayKey(key: string, model: string): Promise<KeyCheck> {
	const { createGateway } = await import("ai");
	const gateway = createGateway({ apiKey: key });
	try {
		await withTimeout(gateway.getCredits(), 15_000);
	} catch (error) {
		return `Vercel AI Gateway didn't accept AI_GATEWAY_API_KEY: ${errorMessage(error)}. Check the key at ${GATEWAY.keyUrl}.`;
	}
	try {
		const { models } = await withTimeout(gateway.getAvailableModels(), 15_000);
		if (!models.some((available) => available.id === model)) {
			return `Vercel AI Gateway has no model called ${model}. Pick one from ${GATEWAY.keyUrl}/models, and set it as model in the config.`;
		}
	} catch {
		// The key works, which is what matters. The model shows up on first use.
	}
	return undefined;
}

/** Looks up the model, which costs nothing and needs a working key. */
async function checkModelUrl(
	name: string,
	keyName: string,
	model: string,
	request: { url: string; headers: Record<string, string> },
): Promise<KeyCheck> {
	let response: Response;
	try {
		response = await fetch(request.url, {
			headers: request.headers,
			signal: AbortSignal.timeout(15_000),
		});
	} catch (error) {
		return `Couldn't reach ${name} to check ${keyName}: ${errorMessage(error)}. A bad key shows on the first run that writes a step.`;
	}
	if (response.ok) return undefined;
	if (response.status === 404) {
		return `${name} has no model called ${model}. Set one it has as model in the config.`;
	}
	if ([400, 401, 403].includes(response.status)) {
		return `${name} didn't accept ${keyName} (HTTP ${response.status}). Check the key.`;
	}
	return `${name} couldn't check ${keyName} right now (HTTP ${response.status}). A bad key shows on the first run that writes a step.`;
}

function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
	return Promise.race([
		promise,
		new Promise<never>((_, reject) =>
			setTimeout(() => reject(new Error("timed out")), milliseconds).unref(),
		),
	]);
}

function errorMessage(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	return message.split("\n")[0]?.replace(/\.$/, "") ?? message;
}
