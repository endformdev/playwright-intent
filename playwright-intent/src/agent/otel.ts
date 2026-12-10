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

/**
 * Emits a custom OpenTelemetry span when `playwright-opentelemetry` is active
 * in the worker, or runs `fn` directly with a no-op span otherwise.
 */
export function withOtelSpan<T>(
	name: string,
	fn: (span: OtelActiveSpan) => T | Promise<T>,
	options?: OtelWithSpanOptions,
): Promise<T> {
	const runtime = getOtelRuntime();
	if (!runtime) {
		return Promise.resolve().then(() => fn(NOOP_SPAN));
	}
	return runtime.withSpan(name, fn, options);
}
