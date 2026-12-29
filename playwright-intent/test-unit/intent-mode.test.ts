import type { APIRequestContext, TestInfo } from "@playwright/test";
import type { FullConfig } from "@playwright/test/reporter";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { IntentAgent } from "../src/agent/agent";
import { IntentConfigError } from "../src/errors";
import { createTestScope } from "../src/fixture/test-scope";
import {
	INTENT_MODE_ENV,
	type IntentMode,
	type IntentConfig,
	resolveIntentMode,
} from "../src/options";
import IntentReporter from "../src/reporter/reporter";
import { REPLAY_ATTACHMENT } from "../src/store/change-record";
import type { IntentStoreProvider } from "../src/store/store";

const originalModeEnv = process.env[INTENT_MODE_ENV];

afterEach(() => {
	if (originalModeEnv === undefined) {
		delete process.env[INTENT_MODE_ENV];
	} else {
		process.env[INTENT_MODE_ENV] = originalModeEnv;
	}
});

describe("resolveIntentMode", () => {
	test("defaults to auto when neither env nor option is set", () => {
		expect(resolveIntentMode(undefined, {})).toBe("auto");
	});

	test("uses use.intentConfig.mode when env is unset or empty", () => {
		expect(resolveIntentMode("replay", {})).toBe("replay");
		expect(resolveIntentMode("replay", { [INTENT_MODE_ENV]: "   " })).toBe(
			"replay",
		);
		expect(resolveIntentMode("auto", {})).toBe("auto");
	});

	test("prefers PLAYWRIGHT_INTENT_MODE over use.intentConfig.mode", () => {
		expect(resolveIntentMode("auto", { [INTENT_MODE_ENV]: "replay" })).toBe(
			"replay",
		);
		expect(resolveIntentMode("replay", { [INTENT_MODE_ENV]: "auto" })).toBe(
			"auto",
		);
		expect(resolveIntentMode("auto", { [INTENT_MODE_ENV]: " replay " })).toBe(
			"replay",
		);
	});

	test("throws IntentConfigError on unknown mode values", () => {
		expect(() =>
			resolveIntentMode(undefined, { [INTENT_MODE_ENV]: "strict" }),
		).toThrow(IntentConfigError);
		expect(() => resolveIntentMode("record" as IntentMode, {})).toThrow(
			IntentConfigError,
		);
	});
});

describe("replay mode in createTestScope", () => {
	test("disables agent and forces read-only updates when mode is replay", () => {
		const store = fakeStore({
			updates: () => ({ refused: false, delivered: true, awaitsReview: true }),
		});
		const options: IntentConfig = {
			mode: "replay",
			agent: fakeAgent(),
			store,
		};

		const scope = createTestScope(
			options,
			fakeTestInfo(),
			{} as APIRequestContext,
			{ actionTimeout: 0, testIdAttribute: "data-testid" },
		);

		expect(scope.mode).toBe("replay");
		expect(scope.modeSource).toBe("option");
		expect(scope.agent).toBeNull();
		expect(scope.updates).toEqual({
			refused: true,
			delivered: false,
			awaitsReview: false,
		});
	});

	test("env PLAYWRIGHT_INTENT_MODE=replay overrides options.mode=auto", () => {
		process.env[INTENT_MODE_ENV] = "replay";
		const store = fakeStore({
			updates: () => ({
				refused: false,
				delivered: false,
				awaitsReview: false,
			}),
		});
		const scope = createTestScope(
			{ mode: "auto", agent: fakeAgent(), store },
			fakeTestInfo(),
			{} as APIRequestContext,
			{ actionTimeout: 0, testIdAttribute: "data-testid" },
		);

		expect(scope.mode).toBe("replay");
		expect(scope.modeSource).toBe("env");
		expect(scope.agent).toBeNull();
		expect(scope.updates.refused).toBe(true);
	});
});

describe("replay mode in IntentReporter", () => {
	test("still runs store.prepare but skips store.deliver in replay mode", async () => {
		const prepare = vi.fn(async () => {});
		const deliver = vi.fn(async () => {});
		const store = fakeStore({ prepare, deliver });

		const reporter = new IntentReporter({
			mode: "replay",
			store,
			configDir: "/tmp/intent-test",
		});
		await reporter.onEnd();

		expect(prepare).toHaveBeenCalledTimes(1);
		expect(deliver).not.toHaveBeenCalled();
	});

	test("skips store.deliver when mode: replay is only set under use.intentConfig", async () => {
		const deliver = vi.fn(async () => {});
		const store = fakeStore({ deliver });
		const reporter = new IntentReporter({ store });
		const config = {
			configFile: "/tmp/intent-test/playwright.config.ts",
			rootDir: "/tmp/intent-test",
			shard: null,
			projects: [{ use: { intentConfig: { mode: "replay", store } } }],
		} as unknown as FullConfig;

		reporter.onBegin(config, { allTests: () => [] } as never);
		await reporter.onEnd();

		expect(deliver).not.toHaveBeenCalled();
	});

	test("skips store.deliver when merged attempts carry the replay marker without env or use.intentConfig", async () => {
		const deliver = vi.fn(async () => {});
		const store = fakeStore({ deliver });
		const reporter = new IntentReporter({ store });
		const config = {
			configFile: "/tmp/intent-test/playwright.config.ts",
			rootDir: "/tmp/intent-test",
			shard: null,
			projects: [{ use: {} }],
		} as unknown as FullConfig;
		const suite = {
			allTests: () => [
				{
					titlePath: () => ["checkout.spec.ts", "completes checkout"],
					results: [
						{
							status: "passed",
							attachments: [
								{ name: REPLAY_ATTACHMENT, contentType: "text/plain" },
							],
						},
					],
				},
			],
		};

		reporter.onBegin(config, suite as never);
		await reporter.onEnd();

		expect(deliver).not.toHaveBeenCalled();
	});

	test("does not require reporter options for a delivering store without prepare in replay mode", () => {
		process.env[INTENT_MODE_ENV] = "replay";
		const store = fakeStore({
			updates: () => ({ refused: false, delivered: true, awaitsReview: false }),
		});
		const reporter = new IntentReporter();
		const config = {
			configFile: "/tmp/intent-test/playwright.config.ts",
			rootDir: "/tmp/intent-test",
			shard: null,
			projects: [{ use: { intentConfig: { store } } }],
		} as unknown as FullConfig;

		expect(() =>
			reporter.onBegin(config, { allTests: () => [] } as never),
		).not.toThrow();
	});
});

function fakeStore(
	overrides: Partial<IntentStoreProvider> = {},
): IntentStoreProvider {
	return {
		open: () => ({
			get: async () => null,
			put: async () => {},
			delete: async () => {},
		}),
		updates: () => ({ refused: false, delivered: false, awaitsReview: false }),
		...overrides,
	};
}

function fakeAgent(): IntentAgent {
	return {
		generate: async () => ({
			status: "failed",
			message: "unused",
			transcript: "",
		}),
		diagnose: async () => ({
			action: "fail",
			reason: "unused",
			transcript: "",
		}),
	};
}

function fakeTestInfo(): TestInfo {
	return {
		config: {
			configFile: "/tmp/intent-test/playwright.config.ts",
			rootDir: "/tmp/intent-test",
		},
		file: "/tmp/intent-test/tests/example.spec.ts",
		titlePath: ["tests/example.spec.ts", "example test"],
	} as unknown as TestInfo;
}

test("no-model overrides the config and skips delivery", async () => {
	process.env[INTENT_MODE_ENV] = "no-model";
	const deliver = vi.fn(async () => {});
	const store = fakeStore({ deliver });
	const scope = createTestScope(
		{ mode: "auto", model: "mock", store },
		fakeTestInfo(),
		{} as APIRequestContext,
		{ actionTimeout: 0, testIdAttribute: "data-testid" },
	);
	expect(scope.mode).toBe("no-model");
	expect(scope.model).toBeUndefined();
	expect(scope.agent).toBeNull();
	expect(scope.updates.refused).toBe(true);
	await new IntentReporter({ store }).onEnd();
	expect(deliver).not.toHaveBeenCalled();
});
