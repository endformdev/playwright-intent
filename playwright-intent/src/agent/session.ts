import { stripTypeScriptTypes } from "node:module";
import { inspect } from "node:util";
import { verifyContext } from "../step/read-only";
import type { StepKind } from "../step/step-path";
import type { StepContext } from "../step/run-step";
import type { AgentSession, RunResult } from "./agent";
import { observePage } from "./observe";

/** Keeps a wrong guess from using up the agent's time. */
export const EXPLORATION_ACTION_TIMEOUT_MS = 5_000;

export interface SessionOptions {
	/** `use.actionTimeout`, restored after each run. */
	actionTimeout: number | undefined;
	/** `use.testIdAttribute`. */
	testIdAttribute: string;
}

/**
 * Exploration runs through this instead of a step file. It isn't kept, so it
 * doesn't need the loader, and the agent is free to be as messy as it likes.
 */
export function createAgentSession(
	context: StepContext,
	{ actionTimeout, testIdAttribute }: SessionOptions,
	kind: StepKind | undefined,
): AgentSession {
	const bindings = kind === "verify" ? verifyContext(context) : context;
	const params = [...Object.keys(bindings), "console"].join(", ");
	return {
		observe: () => observePage(context.page, testIdAttribute),

		async run(code) {
			const logs: string[] = [];
			const log = (...args: unknown[]) =>
				void logs.push(args.map(describeReturn).join(" "));
			const capturedConsole = { log, info: log, warn: log, error: log };
			const result: Pick<RunResult, "ok" | "value" | "error"> = { ok: true };

			context.context.setDefaultTimeout(EXPLORATION_ACTION_TIMEOUT_MS);
			try {
				// Parse the snippet as a function body. Node rejects a top-level
				// return when stripping types from a standalone module.
				const source = stripTypeScriptTypes(
					`async ({ ${params} }) => {\n${code}\n}`,
				);
				const run = new Function(`return ${source}`)();
				const value = await run({ ...bindings, console: capturedConsole });
				if (value !== undefined) result.value = describeReturn(value);
			} catch (error) {
				result.ok = false;
				result.error = error instanceof Error ? error.message : String(error);
			} finally {
				// The same call Playwright makes for `use.actionTimeout`.
				context.context.setDefaultTimeout(actionTimeout || 0);
			}

			return {
				...result,
				logs,
				observation: await observePage(context.page, testIdAttribute),
			};
		},
	};
}

/** The transcript only needs a preview. The judge gets the actual evidence. */
function describeReturn(value: unknown): string {
	if (Buffer.isBuffer(value)) return `[Buffer, ${value.length} bytes]`;
	if (typeof value !== "object" || value === null)
		return String(value).slice(0, 4000);
	return inspect(value, {
		depth: 3,
		maxArrayLength: 20,
		maxStringLength: 1000,
	}).slice(0, 4000);
}
