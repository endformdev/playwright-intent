import { test as base } from "@playwright/test";
import { createIntentTest } from "./fixture/intent-fixture";

export * from "@playwright/test";

export const test = createIntentTest(base);

/** Like Playwright's, so `import test from` keeps working. */
export default test;

// The agent types are only exported for this library's e2e scripted agent.
export type {
	AgentSession,
	DiagnoseTask,
	FailureContextInput,
	FailureContextProvider,
	FailureDecision,
	GenerateOutcome,
	GenerateTask,
	IntentAgent,
	Observation,
	RunResult,
} from "./agent/agent";
export type { IntentPrompts } from "./agent/prompts";
export { defaultPrompts } from "./agent/prompts";
export * from "./errors";
export type {
	Intent,
	IntentActions,
	IntentFixtures,
} from "./fixture/intent-fixture";
export { createIntentTest } from "./fixture/intent-fixture";
export {
	INTENT_MODE_ENV,
	type IntentLimits,
	type IntentMode,
	type IntentConfig,
	type IntentUseConfig,
} from "./options";
export type { StepVariables } from "./step/intent-text";
export type { StepContext, VerifyContext } from "./step/run-step";
export type { ChangeRecord } from "./store/change-record";
export type { ChangeSet, RunChange, RunDiagnosis } from "./reporter/change-set";
export type {
	DeliveryInput,
	IntentStore,
	IntentStoreProvider,
	PrepareInput,
	StepUpdates,
} from "./store/store";
