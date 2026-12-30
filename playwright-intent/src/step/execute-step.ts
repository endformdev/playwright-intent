import { judge } from "../agent/judge";
import type { TestScope } from "../fixture/test-scope";
import { stepModuleUrl } from "../loader/step-loader";
import { verifyContext } from "./read-only";
import type { StepContext, VerifyContext } from "./run-step";
import type { Step } from "./step-path";

type StepFunction = (context: StepContext | VerifyContext) => Promise<unknown>;

export async function executeStep(
	scope: TestScope,
	context: StepContext,
	step: Step,
	file: string,
	running?: { started: boolean },
) {
	const execute = (await import(stepModuleUrl(file))).default as StepFunction;
	if (running) running.started = true;
	if (step.kind === "do") {
		await execute(context);
		return;
	}
	const readOnly = verifyContext(context);
	const evidence = await execute(readOnly);
	if (evidence !== undefined) {
		await judge(scope, step.intent, evidence, () => execute(readOnly));
	}
}
