/** Base class, so users and the failure flow can recognise library errors. */
export class IntentError extends Error {
	constructor(message: string) {
		super(message);
		this.name = new.target.name;
	}
}

/** `use.intentConfig` is missing something it can't run without. */
export class IntentConfigError extends IntentError {}

/** The store couldn't read or save steps, so nothing can be trusted to run. */
export class IntentStoreError extends IntentError {}

/** The store's `updates` policy stopped a step from changing. */
export class IntentChangeRejectedError extends IntentError {}

/**
 * The test passed with a change `propose()` saved. It stays red until someone
 * applies the change, instead of Playwright exiting 0.
 */
export class IntentChangeProposedError extends IntentError {}

/** Two `intent.do` calls in one test map to the same step file. */
export class IntentDuplicateStepError extends IntentError {}

/** A stored step belongs to a different test, or isn't a step file at all. */
export class IntentStepConflictError extends IntentError {}

/** Placeholders and variables passed to `intent.do` don't match. */
export class IntentVariablesError extends IntentError {}

/** A step needs generating, but `use.intentConfig` has no `model` or `agent`. */
export class IntentNoAgentError extends IntentError {}

/** The agent finished with `failed`. Nothing was saved. */
export class IntentAgentFailedError extends IntentError {}

/**
 * The cache is ready, but this attempt can't continue from the current page.
 * The test fails on purpose, and the next retry replays from a clean page.
 */
export class IntentRewindError extends IntentError {}

/** The judge evaluated a verification and found that it did not hold. */
export class IntentVerificationError extends IntentError {}

/** The judge could not evaluate the evidence. */
export class IntentJudgeError extends IntentError {}
