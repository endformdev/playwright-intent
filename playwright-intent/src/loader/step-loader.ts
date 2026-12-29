import fs from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { INTENT_DIRECTORY } from "../step/step-path";

// Only change the URL for files this worker has already imported. Node caches
// each module by URL, including a failed import that a repair can fix.
const revisions = new Map<string, number>();

export function stepModuleUrl(file: string): string {
	const revision = revisions.get(file) ?? 0;
	revisions.set(file, revision);
	const url = pathToFileURL(file);
	if (revision) url.searchParams.set("revision", String(revision));
	return url.href;
}

export function invalidateStep(file: string): void {
	const revision = revisions.get(file);
	if (revision !== undefined) revisions.set(file, revision + 1);
}

const REGISTERED = Symbol.for("playwright-intent.step-loader");
const STEP_PATH_SEGMENT = `/${INTENT_DIRECTORY}/`;

/**
 * Loads `.intent/*.ts` without Playwright's Babel transform.
 *
 * Babel shifts line numbers, and for files imported during a test Playwright
 * can't map them back, so traces point at the wrong line. Stripping types
 * replaces them with spaces, which keeps every line where it was. Node runs
 * the most recently registered hook first, so this goes before Playwright's.
 */
export function registerStepLoader(): void {
	const state = globalThis as { [REGISTERED]?: boolean };
	if (state[REGISTERED]) return;
	state[REGISTERED] = true;

	registerHooks({
		load(url, context, nextLoad) {
			if (!isStepUrl(url)) return nextLoad(url, context);
			const source = fs.readFileSync(fileURLToPath(url), "utf8");
			return {
				format: "module",
				shortCircuit: true,
				source: stripTypeScriptTypes(source),
			};
		},
	});
}

function isStepUrl(url: string): boolean {
	return (
		url.startsWith("file:") &&
		url.includes(STEP_PATH_SEGMENT) &&
		new URL(url).pathname.endsWith(".ts")
	);
}
