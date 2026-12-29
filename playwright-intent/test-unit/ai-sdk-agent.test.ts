import { MockLanguageModelV4 } from "ai/test";
import { afterEach, expect, test, vi } from "vitest";
import type {
	AgentSession,
	GenerateTask,
	Observation,
} from "../src/agent/agent";
import { createAiSdkAgent } from "../src/agent/ai-sdk-agent";
import { LOOP_TEXT } from "../src/agent/prompts";

test("an end tool called with other tools waits for their results", async () => {
	const model = mockModel([
		[call("run", { code: "await page.click('a')" }), finish("first")],
		[finish("second")],
	]);
	const session = fakeSession();

	const outcome = await createAiSdkAgent(model).generate(TASK, session);

	expect(outcome).toMatchObject({ status: "solved", code: "second" });
	expect(session.runs).toEqual(["await page.click('a')"]);
	expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).toContain(
		LOOP_TEXT.endWithOtherCalls,
	);
});

test("a turn's runs go one at a time, in order", async () => {
	const model = mockModel([
		[call("run", { code: "first" }), call("run", { code: "second" })],
		[finish("code")],
	]);
	const session = fakeSession();

	await createAiSdkAgent(model).generate(TASK, session);

	expect(session.events).toEqual([
		"start first",
		"end first",
		"start second",
		"end second",
	]);
});

test("a turn's runs after a failed one are skipped", async () => {
	const model = mockModel([
		[
			call("run", { code: "click fails" }),
			call("run", { code: "fill the form" }),
		],
		[call("run", { code: "click again" })],
		[finish("code")],
	]);
	const session = fakeSession();

	await createAiSdkAgent(model).generate(TASK, session);

	expect(session.runs).toEqual(["click fails", "click again"]);
	expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).toContain(
		LOOP_TEXT.skippedAfterFailure,
	);
});

test("a reply without a tool call is asked to continue", async () => {
	const model = mockModel([
		[{ type: "text", text: "I clicked it." }],
		[{ type: "text", text: "Really, I did." }],
		[finish("code")],
	]);

	const outcome = await createAiSdkAgent(model).generate(TASK, fakeSession());

	expect(outcome).toMatchObject({ status: "solved", code: "code" });
	const prompts = model.doGenerateCalls.map(({ prompt }) =>
		JSON.stringify(prompt),
	);
	expect(prompts[1]).toContain(LOOP_TEXT.noToolCall);
	expect(prompts[2]).toContain(LOOP_TEXT.noToolCall);
	// The provider didn't enforce the tool choice, so it stops being forced.
	expect(model.doGenerateCalls.map(({ toolChoice }) => toolChoice)).toEqual([
		{ type: "required" },
		{ type: "auto" },
		{ type: "auto" },
	]);
});

test("a reply without a tool call keeps the turns before it", async () => {
	const model = mockModel([
		[call("run", { code: "await page.click('a')" })],
		[{ type: "text", text: "Done." }],
		[finish("code")],
	]);
	const session = fakeSession();

	const outcome = await createAiSdkAgent(model).generate(TASK, session);

	expect(outcome).toMatchObject({ status: "solved", code: "code" });
	expect(session.runs).toEqual(["await page.click('a')"]);
	// The click really happened, so the model still has to know about it.
	const prompt = JSON.stringify(model.doGenerateCalls[2]?.prompt);
	expect(prompt).toContain("await page.click('a')");
	expect(prompt).toContain(LOOP_TEXT.noToolCall);
	expect(outcome.transcript).toContain("--- 3 turns");
});

test("turns across reminders count toward the limit", async () => {
	const model = mockModel([
		[{ type: "text", text: "Done." }],
		[{ type: "text", text: "Done." }],
		[finish("too late")],
	]);

	const outcome = await createAiSdkAgent(model).generate(
		{ ...TASK, limits: { maxTurns: 2, timeoutMs: 10_000 } },
		fakeSession(),
	);

	expect(outcome).toMatchObject({
		status: "failed",
		message: "The agent didn't finish within 2 turns.",
	});
});

test("without screenshots there's no look tool", async () => {
	const model = mockModel([[finish("code")]]);

	await createAiSdkAgent(model, { screenshots: false }).generate(
		TASK,
		fakeSession(),
	);

	const tools = model.doGenerateCalls[0]?.tools?.map(({ name }) => name);
	expect(tools).toEqual(["run", "finish", "fail"]);
});

test("verification generation knows when it cannot return images", async () => {
	const model = mockModel([[finish("code")]]);
	await createAiSdkAgent(model, { screenshots: false }).generate(
		{ ...TASK, kind: "verify" },
		fakeSession(),
	);
	const request = JSON.stringify(model.doGenerateCalls[0]?.prompt);
	expect(request).toContain("Screenshots are disabled");
	expect(request).not.toContain("screenshot buffers");
});

test("Claude models aren't forced to call a tool", async () => {
	const claude = mockModel([[finish("code")]], "claude-opus-5-5");
	const other = mockModel([[finish("code")]], "gpt-6-luna");

	await createAiSdkAgent(claude).generate(TASK, fakeSession());
	await createAiSdkAgent(other).generate(TASK, fakeSession());

	expect(claude.doGenerateCalls[0]?.toolChoice).toEqual({ type: "auto" });
	expect(other.doGenerateCalls[0]?.toolChoice).toEqual({ type: "required" });
});

const PLAYWRIGHT_OTEL_RUNTIME_SYMBOL = Symbol.for(
	"playwright-opentelemetry.runtime",
);

afterEach(() => {
	delete (globalThis as Record<symbol, unknown>)[
		PLAYWRIGHT_OTEL_RUNTIME_SYMBOL
	];
});

test("look returns observation text and PNG screenshot to the model", async () => {
	const model = mockModel([
		[call("look", {})],
		[finish("await page.click('button')")],
	]);
	const session = fakeSession({
		observe: async () => ({
			...OBSERVATION,
			screenshot: Buffer.from("fake-png-bytes"),
		}),
	});

	const outcome = await createAiSdkAgent(model).generate(TASK, session);

	expect(outcome).toMatchObject({
		status: "solved",
		code: "await page.click('button')",
	});
	const secondPrompt = JSON.stringify(model.doGenerateCalls[1]?.prompt);
	expect(secondPrompt).toContain("image/png");
	expect(secondPrompt).toContain(
		Buffer.from("fake-png-bytes").toString("base64"),
	);
});

test("skips invalid look call when screenshots are disabled without duplicating tool results", async () => {
	const observe = vi.fn(async () => OBSERVATION);
	const model = mockModel([
		[call("look", {})],
		[finish("await page.click('button')")],
	]);
	const session = fakeSession({ observe });

	const outcome = await createAiSdkAgent(model, {
		screenshots: false,
	}).generate(TASK, session);

	expect(outcome).toMatchObject({
		status: "solved",
		code: "await page.click('button')",
	});
	expect(observe).not.toHaveBeenCalled();

	const toolMessages = (model.doGenerateCalls[1]?.prompt ?? []).filter(
		(message) => message.role === "tool",
	);
	expect(toolMessages).toHaveLength(1);
	expect(toolMessages[0]?.content).toHaveLength(1);
});

test("skips malformed JSON for run and lone finish so the model can recover", async () => {
	const model = mockModel([
		[rawCall("run", '{"code": "aw')],
		[rawCall("finish", '{"code": "unterminated')],
		[finish("await page.click('ok')")],
	]);
	const session = fakeSession();

	const outcome = await createAiSdkAgent(model).generate(TASK, session);

	expect(outcome).toMatchObject({
		status: "solved",
		code: "await page.click('ok')",
	});
	expect(session.runs).toEqual([]);
	expect(model.doGenerateCalls).toHaveLength(3);

	const turn2ToolMessages = (model.doGenerateCalls[1]?.prompt ?? []).filter(
		(message) => message.role === "tool",
	);
	expect(turn2ToolMessages).toHaveLength(1);
	expect(turn2ToolMessages[0]?.content).toHaveLength(1);
});

test("merges valid tool results with SDK error results when a turn mixes invalid and valid calls", async () => {
	const model = mockModel([
		[call("look", {}), call("run", { code: "await page.click('a')" })],
		[finish("await page.click('a')")],
	]);
	const session = fakeSession();

	const outcome = await createAiSdkAgent(model, {
		screenshots: false,
	}).generate(TASK, session);

	expect(outcome).toMatchObject({
		status: "solved",
		code: "await page.click('a')",
	});
	expect(session.runs).toEqual(["await page.click('a')"]);

	const toolMessages = (model.doGenerateCalls[1]?.prompt ?? []).filter(
		(message) => message.role === "tool",
	);
	expect(toolMessages).toHaveLength(1);
	const resultIds = (toolMessages[0]?.content ?? []).map(
		(part) => (part as { toolCallId: string }).toolCallId,
	);
	expect(resultIds).toHaveLength(2);
	expect(new Set(resultIds).size).toBe(2);
});

test("returns tool errors to the model when run or observe throws, and skips later runs in the turn", async () => {
	const model = mockModel([
		[call("run", { code: "throws" }), call("run", { code: "skipped" })],
		[call("look", {})],
		[finish("await page.click('recovered')")],
	]);
	const ran: string[] = [];
	const session: AgentSession = {
		observe: async () => {
			throw new Error("Target page has been closed");
		},
		run: async (code) => {
			ran.push(code);
			throw new Error("Execution context was destroyed");
		},
	};

	const outcome = await createAiSdkAgent(model).generate(TASK, session);

	expect(outcome).toMatchObject({
		status: "solved",
		code: "await page.click('recovered')",
	});
	expect(ran).toEqual(["throws"]);
	expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).toContain(
		"Execution context was destroyed",
	);
	expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).toContain(
		LOOP_TEXT.skippedAfterFailure,
	);
	expect(JSON.stringify(model.doGenerateCalls[2]?.prompt)).toContain(
		"Target page has been closed",
	);
});

test("stops with timeout message when session.run hangs past timeoutMs", async () => {
	const model = mockModel([[call("run", { code: "hangs" })]]);
	const session: AgentSession = {
		observe: async () => OBSERVATION,
		run: () => new Promise(() => {}),
	};

	const outcome = await createAiSdkAgent(model).generate(
		{ ...TASK, limits: { maxTurns: 5, timeoutMs: 30 } },
		session,
	);

	expect(outcome).toMatchObject({
		status: "failed",
		message: "The agent didn't finish within 0.03 seconds.",
	});
});

test("ends Model thinking OTel span before executing tools and suppresses fetch capture", async () => {
	const timeline: string[] = [];
	const captureFetchValues: unknown[] = [];
	let spanThrows = 0;
	(globalThis as Record<symbol, unknown>)[PLAYWRIGHT_OTEL_RUNTIME_SYMBOL] = {
		version: 1,
		async withSpan<T>(
			_name: string,
			fn: (span: {
				updateName(): void;
				setAttribute(): void;
				setAttributes(): void;
				addEvent(): void;
				recordException(): void;
				setStatus(): void;
			}) => T | Promise<T>,
			options?: {
				captureFetch?: boolean;
				attributes?: Record<string, unknown>;
			},
		): Promise<T> {
			captureFetchValues.push(options?.captureFetch);
			const turn = options?.attributes?.["playwright_intent.turn"];
			timeline.push(`span:start:${turn}`);
			try {
				return await fn({
					updateName() {},
					setAttribute() {},
					setAttributes() {},
					addEvent() {},
					recordException() {},
					setStatus() {},
				});
			} catch (error) {
				spanThrows += 1;
				throw error;
			} finally {
				timeline.push(`span:end:${turn}`);
			}
		},
		withoutFetchCapture<T>(fn: () => T): T {
			return fn();
		},
	};

	const model = mockModel([
		[{ type: "text", text: "Thinking..." }],
		[call("run", { code: "await page.click('a')" })],
		[finish("await page.click('a')")],
	]);
	const session = fakeSession({
		onRun: (code) => timeline.push(`run:${code}`),
	});

	const outcome = await createAiSdkAgent(model).generate(TASK, session);

	expect(outcome).toMatchObject({ status: "solved" });
	expect(spanThrows).toBe(0);
	expect(captureFetchValues).toEqual([false, false, false]);
	// Each model span ends completely before session.run executes.
	expect(timeline).toEqual([
		"span:start:1",
		"span:end:1",
		"span:start:2",
		"span:end:2",
		"run:await page.click('a')",
		"span:start:3",
		"span:end:3",
	]);
});

const TASK: GenerateTask = {
	kind: "do",
	intent: "open the menu",
	testTitle: "menu",
	testFile: {
		path: "menu.spec.ts",
		source: "await intent.do('open the menu');",
	},
	variableNames: [],
	previousSteps: [],
	limits: { maxTurns: 10, timeoutMs: 10_000 },
};

const OBSERVATION: Observation = {
	url: "https://example.com/",
	title: "Example",
	ariaSnapshot: '- button "Menu"',
	testIds: [],
	screenshot: null,
	console: [],
	pageErrors: [],
};

type GenerateResult = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;
type Content = GenerateResult["content"][number];

function mockModel(
	turns: Content[][],
	modelId = "mock-model",
): MockLanguageModelV4 {
	return new MockLanguageModelV4({
		modelId,
		doGenerate: turns.map((content): GenerateResult => ({
			content,
			finishReason: {
				unified: content.some(({ type }) => type === "tool-call")
					? "tool-calls"
					: "stop",
				raw: undefined,
			},
			usage: {
				inputTokens: {
					total: 1,
					noCache: 1,
					cacheRead: undefined,
					cacheWrite: undefined,
				},
				outputTokens: { total: 1, text: 1, reasoning: undefined },
			},
			warnings: [],
		})),
	});
}

let callCount = 0;

function rawCall(toolName: string, input: string): Content {
	callCount += 1;
	return {
		type: "tool-call",
		toolCallId: `call-${callCount}`,
		toolName,
		input,
	};
}

function call(toolName: string, input: unknown): Content {
	return rawCall(toolName, JSON.stringify(input));
}

function finish(code: string): Content {
	return call("finish", { code, page: "ready" });
}

/** Code containing "fails" fails. `events` shows whether runs overlapped. */
function fakeSession(
	options: {
		observe?: () => Promise<Observation>;
		onRun?: (code: string) => void;
	} = {},
): AgentSession & { runs: string[]; events: string[] } {
	const runs: string[] = [];
	const events: string[] = [];
	return {
		runs,
		events,
		observe: options.observe ?? (async () => OBSERVATION),
		run: async (code) => {
			options.onRun?.(code);
			runs.push(code);
			events.push(`start ${code}`);
			await new Promise((resolve) => setTimeout(resolve, 5));
			events.push(`end ${code}`);
			const ok = !code.includes("fails");
			return {
				ok,
				...(ok ? {} : { error: "Timed out" }),
				logs: [],
				observation: OBSERVATION,
			};
		},
	};
}
