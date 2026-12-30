import { MockLanguageModelV4 } from "ai/test";
import { expect, test, vi } from "vitest";

vi.mock("@playwright/test", () => ({
	test: {
		step: (_name: string, fn: () => unknown) => fn(),
	},
}));

import { evidenceContent, judge, serializeEvidence } from "../src/agent/judge";
import { IntentJudgeError, IntentVerificationError } from "../src/errors";
import type { TestScope } from "../src/fixture/test-scope";

const USAGE = {
	inputTokens: {
		total: 1,
		noCache: 1,
		cacheRead: undefined,
		cacheWrite: undefined,
	},
	outputTokens: { total: 1, text: 1, reasoning: undefined },
};

function mockJudgeModel(verdicts: unknown[]) {
	return new MockLanguageModelV4({
		modelId: "mock-judge",
		doGenerate: verdicts.map((verdict) => ({
			content: [{ type: "text" as const, text: JSON.stringify(verdict) }],
			finishReason: { unified: "stop" as const, raw: undefined },
			usage: USAGE,
			warnings: [],
		})),
	});
}

function fakeScope(model: MockLanguageModelV4): {
	scope: TestScope;
	attachments: Array<{ name: string; body: string }>;
	timeouts: number[];
} {
	const attachments: Array<{ name: string; body: string }> = [];
	const timeouts: number[] = [];
	let currentTimeout = 10_000;
	const scope = {
		model,
		mode: "auto",
		screenshots: true,
		limits: { maxTurns: 10, timeoutMs: 5_000 },
		testInfo: {
			get timeout() {
				return currentTimeout;
			},
			setTimeout(ms: number) {
				currentTimeout = ms;
				timeouts.push(ms);
			},
			async attach(name: string, options: { body?: string | Buffer }) {
				attachments.push({ name, body: String(options.body ?? "") });
			},
		},
	} as unknown as TestScope;
	return { scope, attachments, timeouts };
}

test("keeps falsy evidence and nested screenshots", () => {
	const screenshot = Buffer.from([1, 2, 3]);
	expect(
		evidenceContent(
			"criterion",
			{ data: [false, 0, null, ""], screenshot },
			true,
		),
	).toEqual([
		{
			type: "text",
			text: 'Criterion: criterion\nEvidence: {"data":[false,0,null,""],"screenshot":"[image 1]"}',
		},
		{ type: "image", image: screenshot },
	]);
});

test("hashes both JSON data and screenshot buffer bytes", () => {
	const a = serializeEvidence("c", { shot: Buffer.from([1, 2, 3]) }, true);
	const b = serializeEvidence("c", { shot: Buffer.from([1, 2, 3]) }, true);
	const c = serializeEvidence("c", { shot: Buffer.from([1, 2, 4]) }, true);
	expect(a.hash).toBe(b.hash);
	expect(a.hash).not.toBe(c.hash);
});

test("rejects images when screenshots are disabled", () => {
	expect(() =>
		evidenceContent("criterion", Buffer.from("image"), false),
	).toThrow("screenshots disabled");
});

test("rejects evidence that would silently lose data in JSON", () => {
	for (const value of [
		NaN,
		new Set(["value"]),
		{ data: undefined },
		() => true,
	]) {
		expect(() => evidenceContent("criterion", value, true)).toThrow(
			"Return JSON data",
		);
	}
});

test("passes immediately on stable pass verdict with zero wait", async () => {
	const model = mockJudgeModel([{ verdict: "pass", reason: "Looks good." }]);
	const { scope, attachments } = fakeScope(model);
	const collect = vi.fn(async () => "Welcome!");

	await judge(scope, "friendly message", "Welcome!", collect, [1, 2, 4]);

	expect(model.doGenerateCalls).toHaveLength(1);
	expect(collect).toHaveBeenCalledTimes(1);
	expect(JSON.parse(attachments[0]!.body)).toEqual({
		verdict: "pass",
		reason: "Looks good.",
		attempts: 1,
		waitedMs: 0,
	});
});

test("fails immediately on stable fail verdict without waiting", async () => {
	const model = mockJudgeModel([{ verdict: "fail", reason: "Rude reply." }]);
	const { scope } = fakeScope(model);
	const collect = vi.fn(async () => "Go away.");

	await expect(
		judge(scope, "friendly message", "Go away.", collect, [1, 2, 4]),
	).rejects.toThrow(IntentVerificationError);
	expect(model.doGenerateCalls).toHaveLength(1);
	expect(collect).toHaveBeenCalledTimes(1);
});

test("re-judges when evidence changes mid-stream during a pass verdict", async () => {
	const model = mockJudgeModel([
		{ verdict: "pass", reason: "First sentence is polite." },
		{ verdict: "fail", reason: "Final sentence is hostile." },
	]);
	const { scope, attachments } = fakeScope(model);
	const snapshots = [
		"Please submit receipts. Also, we hate dealing with you.",
		"Please submit receipts. Also, we hate dealing with you.",
		"Please submit receipts. Also, we hate dealing with you.",
	];
	let idx = 0;
	const collect = vi.fn(async () => snapshots[idx++]!);

	await expect(
		judge(
			scope,
			"polite policy summary",
			"Please submit receipts.",
			collect,
			[1, 2, 4],
		),
	).rejects.toThrow("Final sentence is hostile.");

	expect(model.doGenerateCalls).toHaveLength(2);
	expect(JSON.parse(attachments[0]!.body)).toEqual({
		verdict: "fail",
		reason: "Final sentence is hostile.",
		attempts: 2,
		waitedMs: 1,
	});
});

test("hash gate skips re-judging unchanged evidence and passes once evidence updates", async () => {
	const model = mockJudgeModel([
		{ verdict: "wait", reason: "Still loading." },
		{ verdict: "pass", reason: "Confirmation loaded." },
	]);
	const { scope, attachments } = fakeScope(model);
	const snapshots = [
		"Loading...",
		"Thanks for your order!",
		"Thanks for your order!",
	];
	let idx = 0;
	const collect = vi.fn(async () => snapshots[idx++]!);

	await judge(scope, "friendly confirmation", "Loading...", collect, [1, 2, 4]);

	// Attempt 0 judged "Loading..." (wait), waited 1ms -> still "Loading..." (hash gate skipped judge!),
	// waited 2ms -> "Thanks for your order!" (hash changed -> judged -> pass -> stable recheck).
	expect(model.doGenerateCalls).toHaveLength(2);
	expect(JSON.parse(attachments[0]!.body)).toEqual({
		verdict: "pass",
		reason: "Confirmation loaded.",
		attempts: 2,
		waitedMs: 3,
	});
});

test("stuck unchanged loading state makes only one judge call before failing", async () => {
	const model = mockJudgeModel([{ verdict: "wait", reason: "Blank canvas." }]);
	const { scope, attachments } = fakeScope(model);
	const blank = Buffer.from([0, 0, 0, 0]);
	const collect = vi.fn(async () => Buffer.from([0, 0, 0, 0]));

	await expect(
		judge(scope, "upward chart", blank, collect, [1, 2, 4]),
	).rejects.toThrow("still not ready after waiting (Blank canvas.)");

	expect(collect).toHaveBeenCalledTimes(3);
	expect(model.doGenerateCalls).toHaveLength(1);
	expect(JSON.parse(attachments[0]!.body)).toEqual({
		verdict: "wait",
		reason: "Blank canvas.",
		attempts: 1,
		waitedMs: 7,
	});
});

test("returning undefined after a wait verdict never silently passes", async () => {
	const model = mockJudgeModel([{ verdict: "wait", reason: "Loading." }]);
	const { scope, attachments } = fakeScope(model);
	const collect = vi.fn(async () => undefined);

	await expect(
		judge(scope, "friendly confirmation", "Loading...", collect, [1, 2]),
	).rejects.toThrow("still not ready after waiting (Loading.)");

	expect(model.doGenerateCalls).toHaveLength(1);
	expect(JSON.parse(attachments[0]!.body)).toEqual({
		verdict: "wait",
		reason: "Loading.",
		attempts: 1,
		waitedMs: 3,
	});
});

test("stops immediately when updated evidence gets a stable fail verdict", async () => {
	const model = mockJudgeModel([
		{ verdict: "wait", reason: "Loading." },
		{ verdict: "fail", reason: "Error template shown." },
	]);
	const { scope, attachments } = fakeScope(model);
	const collect = vi.fn(async () => "ERR_TEMPLATE_MISSING");

	await expect(
		judge(scope, "friendly confirmation", "Loading...", collect, [1, 2, 4]),
	).rejects.toThrow("Error template shown.");

	expect(model.doGenerateCalls).toHaveLength(2);
	expect(JSON.parse(attachments[0]!.body)).toEqual({
		verdict: "fail",
		reason: "Error template shown.",
		attempts: 2,
		waitedMs: 1,
	});
});

test("attaches last verdict and propagates raw error if collect throws", async () => {
	const model = mockJudgeModel([{ verdict: "wait", reason: "Loading." }]);
	const { scope, attachments } = fakeScope(model);
	const collect = vi.fn(async () => {
		throw new Error("locator detached");
	});

	const error = await judge(
		scope,
		"friendly confirmation",
		"Loading...",
		collect,
		[1, 2, 4],
	).catch((e) => e);

	expect(error).toBeInstanceOf(Error);
	expect(error).not.toBeInstanceOf(IntentJudgeError);
	expect(error.message).toContain("locator detached");
	expect(attachments).toHaveLength(1);
	expect(JSON.parse(attachments[0]!.body)).toMatchObject({
		verdict: "wait",
		reason: "Loading.",
	});
});

test("returns cached pass verdict if evidence flickers and settles back to the same hash", async () => {
	const model = mockJudgeModel([{ verdict: "pass", reason: "Looks good." }]);
	const { scope, attachments } = fakeScope(model);
	const snapshots = ["Welcome!|", "Welcome!"];
	let idx = 0;
	const collect = vi.fn(async () => snapshots[idx++]!);

	await judge(scope, "friendly message", "Welcome!", collect, [1, 2, 4]);

	expect(model.doGenerateCalls).toHaveLength(1);
	expect(JSON.parse(attachments[0]!.body)).toEqual({
		verdict: "pass",
		reason: "Looks good.",
		attempts: 1,
		waitedMs: 1,
	});
});

test("alternating loading frames are judged at most once per distinct hash", async () => {
	const model = mockJudgeModel([
		{ verdict: "wait", reason: "Shimmer frame A." },
		{ verdict: "wait", reason: "Shimmer frame B." },
	]);
	const { scope, attachments } = fakeScope(model);
	const frameA = Buffer.from([1, 0, 0]);
	const frameB = Buffer.from([2, 0, 0]);
	const snapshots = [frameB, frameA, frameB, frameA];
	let idx = 0;
	const collect = vi.fn(async () => snapshots[idx++]!);

	await expect(
		judge(scope, "loaded card", frameA, collect, [1, 2, 4, 8]),
	).rejects.toThrow("still not ready after waiting");

	expect(model.doGenerateCalls).toHaveLength(2);
	expect(JSON.parse(attachments[0]!.body)).toMatchObject({
		verdict: "wait",
		attempts: 2,
		waitedMs: 15,
	});
});

test("rejects malformed verdicts as IntentJudgeError", async () => {
	const model = mockJudgeModel([{ verdict: "maybe", reason: "unsure" }]);
	const { scope } = fakeScope(model);

	await expect(
		judge(scope, "friendly message", "Hi", undefined, [1]),
	).rejects.toThrow(IntentJudgeError);
});
