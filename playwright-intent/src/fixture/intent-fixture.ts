import type { Page, test as base } from "@playwright/test";
import { registerStepLoader } from "../loader/step-loader";
import type { IntentUseConfig } from "../options";
import { handleTestFailure } from "../step/handle-failure";
import type { StepVariables } from "../step/intent-text";
import {
	failPassedProposal,
	startProposalTracking,
} from "../step/record-change";
import { runStep } from "../step/run-step";
import type { StepKind } from "../step/step-path";
import { REPLAY_ATTACHMENT } from "../store/change-record";
import { callLineIn } from "./test-file";
import { createTestScope } from "./test-scope";

export interface IntentActions {
	/**
	 * Carries out a natural-language step.
	 *
	 * @param intent What should happen. Use `{name}` for anything that varies.
	 * @param vars A value for each placeholder. The model gets the names, but
	 *   sees any value written in the test file.
	 */
	do(intent: string, vars?: StepVariables): Promise<void>;
	/** Check the page without interacting. Returned evidence is judged on every run. */
	verify(intent: string, vars?: StepVariables): Promise<void>;
}

/** `intent.do(...)` uses the test's page, and `intent.on(page).do(...)` picks another. */
export interface Intent extends IntentActions {
	on(page: Page): IntentActions;
}

export interface IntentFixtures {
	intent: Intent;
}

/** Adds the `intent` fixture to any test, so it composes with `mergeTests`. */
export function createIntentTest<T extends typeof base>(testBase: T) {
	registerStepLoader();

	return testBase.extend<IntentUseConfig & IntentFixtures>({
		intentConfig: [undefined, { option: true }],

		intent: async (
			{ page, request, intentConfig, actionTimeout, testIdAttribute },
			use,
			testInfo,
		) => {
			const scope = createTestScope(intentConfig, testInfo, request, {
				actionTimeout,
				testIdAttribute,
			});

			if (scope.mode !== "auto") {
				await testInfo.attach(REPLAY_ATTACHMENT, {
					contentType: "text/plain",
					body: "replay",
				});
			}

			await startProposalTracking(scope);

			const on = (target: Page): IntentActions => {
				const step =
					(kind: StepKind) =>
					(intent: string, vars: StepVariables = {}) => {
						const line = callLineIn(testInfo.file);
						return testBase.step(`intent.${kind}: ${intent}`, () =>
							runStep(scope, target, { kind, intent }, vars, line),
						);
					};
				return { do: step("do"), verify: step("verify") };
			};
			await use({ ...on(page), on });

			await handleTestFailure(scope, page);
			await failPassedProposal(scope);
		},
	});
}
