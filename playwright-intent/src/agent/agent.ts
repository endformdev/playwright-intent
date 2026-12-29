import type { Step, StepKind } from "../step/step-path";

/**
 * The boundary between this library and whatever makes decisions.
 *
 * The library owns the browser, the cache and the safety limits. An agent only
 * observes, runs code through its session, and returns one outcome. The
 * built-in AI SDK agent and the scripted e2e agent both implement this
 * interface. It isn't a supported way for users to bring their own agent.
 */
export interface IntentAgent {
	/** A step has no code yet. The session is on the page before the step. */
	generate(task: GenerateTask, session: AgentSession): Promise<GenerateOutcome>;
	/** Something failed. The session is on the live, failed page. */
	diagnose(task: DiagnoseTask, session: AgentSession): Promise<DiagnoseOutcome>;
}

export interface AgentSession {
	observe(): Promise<Observation>;
	/**
	 * Runs Playwright statements in the test's scope. Use it freely: logging
	 * and experiments here never become part of the saved step.
	 */
	run(code: string): Promise<RunResult>;
}

export interface Observation {
	url: string;
	title: string;
	/** `page.ariaSnapshot({ mode: "ai" })`, or null if it couldn't be taken. */
	ariaSnapshot: string | null;
	/** Elements with a test id, which the ARIA snapshot doesn't show. */
	testIds: string[];
	screenshot: Buffer | null;
	console: string[];
	pageErrors: string[];
}

export interface RunResult {
	ok: boolean;
	/** A preview of a value returned during exploration. */
	value?: string;
	error?: string;
	/** `console` output from the code, not from the page. */
	logs: string[];
	observation: Observation;
}

/**
 * The test as it is on disk, so the agent can see the hand-written code around
 * a step. It isn't filtered, so anything written in the file reaches the model.
 */
export interface TestFile {
	/** Relative to the Playwright config. */
	path: string;
	source: string;
	/** The line of this step call, when it can be found. */
	line?: number;
}

export interface StepTask {
	intent: string;
	testTitle: string;
	testFile: TestFile;
	/** Variable names only. The runner does not interpolate values into the prompt. */
	variableNames: string[];
	/** Step labels (method and intent) that already ran in this attempt, in order. */
	previousSteps: string[];
	limits: { maxTurns: number; timeoutMs: number };
}

export interface GenerateTask extends StepTask {
	kind: StepKind;
}

/** `transcript` is attached to the test, to show how the agent got there. */
export type GenerateOutcome =
	| {
			status: "solved";
			/** Statements for the step file, not including what it explored. */
			code: string;
			/**
			 * `ready`: the page is where this step should leave it.
			 * `dirty`: the code is right, but the page can't continue from here.
			 */
			page: "ready" | "dirty";
			transcript?: string;
	  }
	| { status: "failed"; message: string; transcript?: string };

export interface DiagnoseTask extends StepTask {
	kind?: StepKind;
	/** `outside` means the test failed in hand-written code after the steps. */
	location: "step" | "outside";
	error: string;
	code?: string;
	/** Whether the failed step ran nothing that could change the page. */
	pageUnchanged: boolean;
	/** The code of the steps that finished before the failure. */
	steps: (Step & { code: string })[];
	/** Text returned by `use.intentConfig.context`. */
	extraContext?: string;
}

export type FailureDecision =
	/** Only offered when `location` is `step`. */
	| { action: "repair"; code: string; page: "ready" | "dirty"; reason?: string }
	/** Delete these steps from this test, and redo them on the retry. */
	| { action: "regenerate"; steps: string[]; reason?: string }
	/** A real bug, a one-off, or the agent never answered. Leave the cache alone. */
	| { action: "fail"; reason: string };

export type DiagnoseOutcome = FailureDecision & { transcript?: string };

export interface FailureContextInput {
	testTitle: string;
	intent?: string;
	error: string;
}

export type FailureContextProvider = (
	input: FailureContextInput,
) => string | undefined | Promise<string | undefined>;
