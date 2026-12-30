import type { LanguageModel } from "ai";

const PLAYWRIGHT_OTEL_RUNTIME_SYMBOL = Symbol.for(
	"playwright-opentelemetry.runtime",
);

export type OtelSpanAttributeValue = string | number | boolean | string[];

export interface OtelActiveSpan {
	updateName(name: string): void;
	setAttribute(key: string, value: OtelSpanAttributeValue | undefined): void;
	setAttributes(
		attributes: Record<string, OtelSpanAttributeValue | undefined>,
	): void;
	addEvent(
		name: string,
		attributes?: Record<string, OtelSpanAttributeValue | undefined>,
	): void;
	recordException(error: unknown): void;
	setStatus(status: { code: "unset" | "ok" | "error"; message?: string }): void;
}

export interface OtelWithSpanOptions {
	kind?: "internal" | "server" | "client" | "producer" | "consumer";
	attributes?: Record<string, OtelSpanAttributeValue | undefined>;
	captureFetch?: boolean;
}

interface PlaywrightOtelRuntime {
	readonly version: number;
	withSpan<T>(
		name: string,
		fn: (span: OtelActiveSpan) => T | Promise<T>,
		options?: OtelWithSpanOptions,
	): Promise<T>;
	withoutFetchCapture<T>(fn: () => T): T;
}

const NOOP_SPAN: OtelActiveSpan = Object.freeze({
	updateName() {},
	setAttribute() {},
	setAttributes() {},
	addEvent() {},
	recordException() {},
	setStatus() {},
});

function getOtelRuntime(): PlaywrightOtelRuntime | undefined {
	const runtime = (globalThis as Record<symbol, unknown>)[
		PLAYWRIGHT_OTEL_RUNTIME_SYMBOL
	];
	if (
		typeof runtime === "object" &&
		runtime !== null &&
		"version" in runtime &&
		runtime.version === 1 &&
		"withSpan" in runtime &&
		typeof runtime.withSpan === "function"
	) {
		return runtime as PlaywrightOtelRuntime;
	}
	return undefined;
}

export function modelIdFor(model: LanguageModel): string {
	return typeof model === "string" ? model : model.modelId;
}

/**
 * Maps an AI SDK model to an OpenTelemetry `gen_ai.provider.name` value, using
 * well-known GenAI semantic convention names when applicable.
 */
function providerNameFor(model: LanguageModel): string {
	if (typeof model === "string") {
		const prefix = model.includes("/") ? model.split("/")[0] : "";
		return normalizeProviderName(prefix || "gateway");
	}
	return normalizeProviderName(model.provider);
}

function normalizeProviderName(provider: string): string {
	const lower = provider.toLowerCase();
	if (lower === "openai" || lower.startsWith("openai.")) return "openai";
	if (lower === "anthropic" || lower.startsWith("anthropic.")) {
		return "anthropic";
	}
	if (lower.startsWith("google.vertex")) return "gcp.vertex_ai";
	if (lower === "google" || lower.startsWith("google.generative-ai")) {
		return "gcp.gen_ai";
	}
	if (lower.includes("bedrock")) return "aws.bedrock";
	if (lower.startsWith("azure")) return "azure.ai.openai";
	return lower.split(".")[0] || provider;
}

/** Trace the model call without capturing the underlying request or evidence. */
export function withModelSpan<T>(
	model: LanguageModel,
	agent: "intent:generate" | "intent:diagnose" | "intent:judge",
	fn: (span: OtelActiveSpan) => Promise<T>,
	turn?: number,
): Promise<T> {
	const runtime = getOtelRuntime();
	if (!runtime) return fn(NOOP_SPAN);
	const modelId = modelIdFor(model);
	return runtime.withSpan(`chat ${modelId}`, fn, {
		kind: "client",
		captureFetch: false,
		attributes: {
			"gen_ai.operation.name": "chat",
			"gen_ai.provider.name": providerNameFor(model),
			"gen_ai.request.model": modelId,
			"gen_ai.agent.name": agent,
			"playwright_intent.turn": turn,
		},
	});
}
