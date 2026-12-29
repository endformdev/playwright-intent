import { pathToFileURL } from "node:url";
import {
	type APIRequestContext,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { judge } from "../agent/judge";
import { verifyContext } from "./read-only";
import { createAgentSession } from "../agent/session";
import {
	IntentAgentFailedError,
	IntentChangeRejectedError,
	IntentDuplicateStepError,
	IntentError,
	IntentNoAgentError,
	IntentRewindError,
	IntentStepConflictError,
} from "../errors";
import { readTestFile } from "../fixture/test-file";
import type { TestScope } from "../fixture/test-scope";
import { INTENT_MODE_ENV } from "../options";
import { materializeStep } from "../store/local-files";
import { handleStepFailure } from "./handle-failure";
import {
	assertVariablesMatch,
	placeholderNames,
	type StepVariables,
} from "./intent-text";
import { recordChange } from "./record-change";
import { saveStep } from "./save-step";
import { parseStepCode, parseStepHeader } from "./step-file";
import { type Step, stepKey, stepLabel } from "./step-path";

/** What a step file receives. Steps can't import anything else at runtime. */
export interface StepContext {
	page: Page;
	context: BrowserContext;
	request: APIRequestContext;
	expect: typeof expect;
	vars: StepVariables;
}

export type VerifyContext = Pick<StepContext, "page" | "expect" | "vars">;

interface StepCall extends Step {
	key: string;
	line: number | undefined;
}

type StepFunction = (context: StepContext | VerifyContext) => Promise<unknown>;

/** Without `actionTimeout`, a stale locator would wait for the test timeout. */
const DIAGNOSED_ACTION_TIMEOUT_MS = 15_000;

export async function runStep(
	scope: TestScope,
	page: Page,
	step: Step,
	vars: StepVariables,
	line: number | undefined,
): Promise<void> {
	const { intent } = step;
	assertVariablesMatch(intent, vars);

	const key = stepKey({
		testFile: scope.testFile,
		titles: scope.titles,
		...step,
	});
	claimStep(scope, key, intent);

	const context: StepContext = {
		page,
		context: page.context(),
		request: scope.request,
		expect,
		vars,
	};

	const call = { ...step, key, line };
	try {
		const source = await readStep(scope, call);
		const code =
			source === null
				? await generateStep(scope, context, call)
				: await replayStep(scope, context, call, source);
		scope.finishedSteps.push({ ...step, key, code });
	} catch (error) {
		// These already explain themselves, so there's nothing to diagnose.
		if (error instanceof IntentError) scope.diagnosed = true;
		throw error;
	}
}

function claimStep(scope: TestScope, key: string, intent: string): void {
	if (scope.claimedKeys.has(key)) {
		throw new IntentDuplicateStepError(
			`"${intent}" matches another step in this test, so both would use ` +
				`.intent/${key}. Reword one of them.`,
		);
	}
	scope.claimedKeys.add(key);
}

/** Returns the stored source, or null when the step needs generating. */
async function readStep(
	scope: TestScope,
	{ key, intent, kind }: StepCall,
): Promise<string | null> {
	const source = await scope.store.get(key);
	if (source === null) return null;

	const header = parseStepHeader(source);
	if (header === null || header.test !== scope.testTitle) {
		throw new IntentStepConflictError(
			`.intent/${key} doesn't belong to "${scope.testTitle}". Two test ` +
				"titles may map to the same folder, or its header was edited.",
		);
	}
	return header.kind === kind && header.intent === intent ? source : null;
}

// A repair replaces a module the worker has already imported.
const revisions = new Map<string, number>();

async function executeStep(
	scope: TestScope,
	context: StepContext,
	call: StepCall,
	running?: { started: boolean },
) {
	const file = scope.localPath(call.key);
	const url = pathToFileURL(file);
	const revision = revisions.get(file);
	if (revision) url.searchParams.set("revision", String(revision));
	const execute = (await import(url.href)).default as StepFunction;
	if (running) running.started = true;
	if (call.kind === "do") {
		await execute(context);
		return;
	}
	const evidence = await execute(verifyContext(context));
	if (evidence !== undefined) {
		// A verdict or a provider failure is final. Never repair around the judge.
		const diagnosed = scope.diagnosed;
		scope.diagnosed = true;
		await judge(scope, call.intent, evidence);
		scope.diagnosed = diagnosed;
	}
}

/** Returns the code that ended up doing the step. */
async function replayStep(
	scope: TestScope,
	context: StepContext,
	call: StepCall,
	source: string,
): Promise<string> {
	const code = parseStepCode(source);
	const file = scope.localPath(call.key);
	await materializeStep(file, source);

	if (!scope.agent) {
		await executeStep(scope, context, call);
		return code;
	}

	const { actionTimeout } = scope.session;
	const running = { ...call, code, started: false, context };
	scope.currentStep = running;
	context.context.setDefaultTimeout(
		actionTimeout || DIAGNOSED_ACTION_TIMEOUT_MS,
	);
	try {
		await executeStep(scope, context, call, running);
		return code;
	} catch (error) {
		context.context.setDefaultTimeout(actionTimeout || 0);
		const repaired = await handleStepFailure(scope, running, error);
		revisions.set(file, (revisions.get(file) ?? 0) + 1);
		if (call.kind === "verify") await executeStep(scope, context, call);
		return repaired;
	} finally {
		context.context.setDefaultTimeout(actionTimeout || 0);
		scope.currentStep = null;
	}
}

/** Returns the generated code. */
async function generateStep(
	scope: TestScope,
	context: StepContext,
	call: StepCall,
): Promise<string> {
	const { key, intent, kind, line } = call;
	if (scope.mode !== "auto") {
		const origin =
			scope.modeSource === "env"
				? `${INTENT_MODE_ENV}=${scope.mode}`
				: `use.intentConfig.mode="${scope.mode}"`;
		throw new IntentChangeRejectedError(
			`Replay mode (${origin}) refused to generate missing step "${intent}" at .intent/${key}. ` +
				"Run in auto mode to generate and save it first.",
		);
	}
	if (scope.updates.refused) {
		throw new IntentChangeRejectedError(
			`The updates policy refused to generate "${intent}" at .intent/${key}. ` +
				"Run this where changes can be kept, then commit them.",
		);
	}
	if (!scope.agent) {
		throw new IntentNoAgentError(
			`Generating "${intent}" needs a model. Set use.intentConfig.model in playwright.config.ts to a Vercel AI Gateway id like "openai/gpt-6-luna", or to a model from an AI SDK provider. See https://endform.dev/docs/intent/models`,
		);
	}
	const agent = scope.agent;
	const testFile = await readTestFile(scope, line);

	scope.testInfo.setTimeout(scope.testInfo.timeout + scope.limits.timeoutMs);

	const outcome = await test.step(
		"agent: generate",
		() =>
			agent.generate(
				{
					intent,
					kind,
					testTitle: scope.testTitle,
					testFile,
					variableNames: placeholderNames(intent),
					previousSteps: scope.finishedSteps.map(stepLabel),
					limits: scope.limits,
				},
				createAgentSession(context, scope.session, kind),
			),
		{ box: true },
	);

	if (outcome.transcript) {
		await scope.testInfo.attach(`agent: ${intent}`, {
			body: outcome.transcript,
			contentType: "text/plain",
		});
	}

	if (outcome.status === "failed") {
		throw new IntentAgentFailedError(
			`The agent couldn't complete "${intent}": ${outcome.message}`,
		);
	}

	const source = await saveStep(scope, call, outcome.code);
	await recordChange(scope, { kind: "write", key, cause: "generate", source });

	if (outcome.page === "dirty") {
		throw new IntentRewindError(
			`Saved .intent/${key}, but the page can't continue from here. ` +
				"A retry, or the next run, will replay it from a clean page.",
		);
	}
	// Actions already ran during exploration. Only the final verification
	// function determines whether to use the judge.
	if (kind === "verify") {
		try {
			await executeStep(scope, context, call);
		} catch (error) {
			scope.diagnosed = true;
			throw error;
		}
	}
	return outcome.code;
}
