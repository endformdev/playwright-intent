import { MockLanguageModelV4 } from "ai/test";
import { expect, test } from "vitest";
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

test("Claude models aren't forced to call a tool", async () => {
	const claude = mockModel([[finish("code")]], "claude-opus-5-5");
	const other = mockModel([[finish("code")]], "gpt-6-luna");

	await createAiSdkAgent(claude).generate(TASK, fakeSession());
	await createAiSdkAgent(other).generate(TASK, fakeSession());

	expect(claude.doGenerateCalls[0]?.toolChoice).toEqual({ type: "auto" });
	expect(other.doGenerateCalls[0]?.toolChoice).toEqual({ type: "required" });
});

const TASK: GenerateTask = {
	intent: "open the menu",
	testTitle: "menu",
	testFile: { path: "menu.spec.ts", source: "await ai.do('open the menu');" },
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

function call(toolName: string, input: unknown): Content {
	callCount += 1;
	return {
		type: "tool-call",
		toolCallId: `call-${callCount}`,
		toolName,
		input: JSON.stringify(input),
	};
}

function finish(code: string): Content {
	return call("finish", { code, page: "ready" });
}

/** Code containing "fails" fails. `events` shows whether runs overlapped. */
function fakeSession(): AgentSession & { runs: string[]; events: string[] } {
	const runs: string[] = [];
	const events: string[] = [];
	return {
		runs,
		events,
		observe: async () => OBSERVATION,
		run: async (code) => {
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
