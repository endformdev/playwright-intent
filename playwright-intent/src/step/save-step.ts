import { IntentAgentFailedError } from "../errors";
import type { TestScope } from "../fixture/test-scope";
import { invalidateStep } from "../loader/step-loader";
import { materializeStep, writeFileAtomic } from "../store/local-files";
import { executeStep } from "./execute-step";
import type { StepContext } from "./run-step";
import { renderStepFile } from "./step-file";
import { INTENT_DIRECTORY, type Step, stepFileName } from "./step-path";

export async function saveStep(
	scope: TestScope,
	context: StepContext,
	step: Step & { key: string },
	{ code, page }: { code: string; page: "ready" | "dirty" },
): Promise<string> {
	const { key, kind, intent } = step;
	const source = renderStepFile({ kind, intent, test: scope.testTitle, code });

	// Actions already ran during exploration. Run the exact verification module
	// in this attempt's output directory before touching any existing step.
	if (kind === "verify") {
		const { testInfo } = scope;
		const candidate = testInfo.outputPath(INTENT_DIRECTORY, stepFileName(step));
		try {
			if (page === "dirty") {
				throw new IntentAgentFailedError(
					`The page isn't ready to verify "${intent}". No verification was saved.`,
				);
			}
			await writeFileAtomic(candidate, source);
			await executeStep(scope, context, step, candidate);
			// A soft assertion can fail without throwing.
			if (testInfo.status !== "passed") {
				throw new IntentAgentFailedError(
					`The test failed before "${intent}" could be saved.`,
				);
			}
		} catch (error) {
			scope.diagnosed = true;
			await testInfo.attach(`attempted verification: ${intent}`, {
				body: source,
				contentType: "text/plain",
			});
			throw error;
		}
	}

	await scope.store.put(key, source);
	const file = scope.localPath(key);
	await materializeStep(file, source);
	invalidateStep(file);
	return source;
}
