import { stripVTControlCharacters } from "node:util";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import type { ChangeRecord, IntentMode } from "playwright-intent";
import { WORKSPACES } from "../global-setup";
import {
	AGENT_CALLS_FILE,
	type AgentCall,
	type AgentScript,
} from "../project/scripted-agent";
import {
	MODEL_CALLS_FILE,
	MODEL_SCRIPT_FILE,
	type ModelScript,
} from "../project/scripted-model";
import type { ShopVariant } from "../project/shop/app";
import { LocalCacheApi } from "./cache-api";
import { FakeGitHub } from "./fake-github";
import { readTrace, type TraceContents } from "./trace";

const PROJECT_TEMPLATE = path.resolve(import.meta.dirname, "..", "project");
const PLAYWRIGHT_CLI = createRequire(import.meta.url).resolve(
	"@playwright/test/cli",
);

export interface RunOptions {
	retries?: number;
	shop?: ShopVariant;
	/** Runs as if on CI, which picks the project's `updates.ci`. */
	ci?: boolean;
	/** Uses this policy for every run, instead of a local and CI pair. */
	updates?: "allow" | "refuse" | "commit" | "propose";
	/** Adds the reporter without passing it the intent options. */
	withoutReporterOptions?: boolean;
	/** Leaves the intent reporter out of the config. */
	withoutReporter?: boolean;
	/** Sends this token to the cache API, instead of the one it accepts. */
	cacheToken?: string;
	/** Passes `--shard` and adds a blob report for `mergeReports` to read. */
	shard?: string;
	/** Runs as a GitHub Actions job for this fake's pull request. */
	github?: FakeGitHub;
	/** Makes that pull request come from a fork. */
	fromFork?: boolean;
	/** Runs with a config that sets no `use.intentConfig.store`. */
	withoutStore?: boolean;
	/** Runs without an agent, like a config that sets no model. */
	withoutAgent?: boolean;
	/** Test files to run. Defaults to the checkout test, which passes cleanly. */
	files?: string[];
	grep?: string;
	/** Text for `use.intentConfig.context` to return. */
	failureContext?: string;
	/** Sets `use.intentConfig.prompts.generate`. `{default}` is the built-in text. */
	generatePrompt?: string;
	/** Sets `use.intentConfig.prompts.diagnose`. `{default}` is the built-in text. */
	diagnosePrompt?: string;
	/** Sets the test timeout, to reach timeouts quickly. */
	timeout?: number;
	/** Sets PLAYWRIGHT_INTENT_MODE for the test run. */
	mode?: IntentMode;
}

export interface TestResultSummary {
	/** Playwright's overall result: `flaky` means it passed on a retry. */
	outcome: "expected" | "unexpected" | "flaky" | "skipped";
	attempts: string[];
	/** The first line of each error, across all attempts. */
	errors: string[];
	/** The error snippets Playwright printed, across all attempts. */
	snippets: string[];
	/** The names of everything attached, across all attempts. */
	attachments: string[];
	/** The `intent-change` records, with the attempt that attached each. */
	changes: (ChangeRecord & { attempt: number })[];
	/** What the library reported about failures, across all attempts. */
	notes: string[];
	trace(attempt?: number): TraceContents;
}

export interface ReportedChange {
	key: string;
	kind: string;
	cause: string;
	reason?: string;
}

/** What the reporter printed about the run's step changes. */
export interface ReportedChanges {
	passed: ReportedChange[];
	failed: ReportedChange[];
	diagnoses: { test: string; reason: string }[];
}

export interface RunResult {
	exitCode: number;
	output: string;
	reported: ReportedChanges;
	test(title: string): TestResultSummary;
}

export interface ProjectOptions {
	id: string;
	moduleType?: "esm" | "cjs";
	/** Uses `remoteStore` with this cache API, instead of `fileStore`. */
	cacheApi?: LocalCacheApi;
}

/** A private copy of the dogfood project, driven by a flow. */
export class Project {
	readonly directory: string;
	readonly #cacheApi?: LocalCacheApi;

	private constructor(directory: string, cacheApi?: LocalCacheApi) {
		this.directory = directory;
		this.#cacheApi = cacheApi;
	}

	static async create(options: ProjectOptions): Promise<Project> {
		const directory = path.join(WORKSPACES, options.id);
		await fs.cp(PROJECT_TEMPLATE, directory, { recursive: true });
		await fs.writeFile(
			path.join(directory, "package.json"),
			JSON.stringify({
				name: "dogfood",
				private: true,
				...(options.moduleType === "cjs" ? {} : { type: "module" }),
			}),
		);
		return new Project(directory, options.cacheApi);
	}

	async scriptAgent(script: AgentScript): Promise<void> {
		await fs.writeFile(this.#path("agent-script.json"), JSON.stringify(script));
	}

	/** Uses the real built-in agent, on a model that follows this script. */
	async scriptModel(script: ModelScript): Promise<void> {
		await fs.writeFile(this.#path(MODEL_SCRIPT_FILE), JSON.stringify(script));
	}

	async run(options: RunOptions = {}): Promise<RunResult> {
		const args = [
			PLAYWRIGHT_CLI,
			"test",
			`--retries=${options.retries ?? 0}`,
			...(options.grep ? ["--grep", options.grep] : []),
			...(options.timeout ? [`--timeout=${options.timeout}`] : []),
			...(options.shard ? [`--shard=${options.shard}`] : []),
			...(options.files ?? ["tests/checkout.spec.ts"]),
		];

		return this.#runCli(args, options);
	}

	/**
	 * Merges the blob reports left by `shard` runs, like a CI merge job. The
	 * reporter reads its own config, so pass the policy the shards ran with.
	 */
	async mergeReports(
		options: Pick<RunOptions, "ci" | "github" | "updates"> = {},
	): Promise<RunResult> {
		return this.#runCli(
			[
				PLAYWRIGHT_CLI,
				"merge-reports",
				"-c",
				"playwright.config.ts",
				"blob-report",
			],
			options,
		);
	}

	/** Lists the tests with `--list`, which runs none of them. */
	async list(): Promise<{ exitCode: number; output: string }> {
		return spawnPlaywright(
			[PLAYWRIGHT_CLI, "test", "--list", "tests/checkout.spec.ts"],
			this.directory,
			this.#environment({}),
		);
	}

	/** Everything in `.intent`, relative to it and sorted. */
	async stepFiles(): Promise<string[]> {
		return listFiles(this.#path(".intent"));
	}

	async readStep(key: string): Promise<string> {
		return fs.readFile(this.#path(".intent", key), "utf8");
	}

	async writeStep(key: string, source: string): Promise<void> {
		await fs.mkdir(path.dirname(this.#path(".intent", key)), {
			recursive: true,
		});
		await fs.writeFile(this.#path(".intent", key), source);
	}

	async clearLocalSteps(): Promise<void> {
		await fs.rm(this.#path(".intent"), { recursive: true, force: true });
	}

	/** The prompt and tools of each model call, as JSON. */
	async modelCalls(): Promise<string[]> {
		const log = await fs
			.readFile(this.#path(MODEL_CALLS_FILE), "utf8")
			.catch(() => "");
		return log.split("\n").filter(Boolean);
	}

	async agentCalls(): Promise<AgentCall[]> {
		const log = await fs
			.readFile(this.#path(AGENT_CALLS_FILE), "utf8")
			.catch(() => "");
		return log
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as AgentCall);
	}

	async writeFile(file: string, contents: string): Promise<void> {
		await fs.writeFile(this.#path(file), contents);
	}

	async replaceInFile(file: string, from: string, to: string): Promise<void> {
		const contents = await fs.readFile(this.#path(file), "utf8");
		if (!contents.includes(from)) {
			throw new Error(`"${from}" isn't in ${file}.`);
		}
		await fs.writeFile(this.#path(file), contents.replace(from, to));
	}

	async cleanUp(): Promise<void> {
		await fs.rm(this.directory, { recursive: true, force: true });
	}

	async #runCli(args: string[], options: RunOptions): Promise<RunResult> {
		if (options.github) await this.#writePullRequestEvent(options);
		const { exitCode, output } = await spawnPlaywright(
			args,
			this.directory,
			this.#environment(options),
		);
		const report = await fs
			.readFile(this.#path("report.json"), "utf8")
			.catch(() => {
				throw new Error(`Playwright wrote no report:\n${output}`);
			});
		return createRunResult(exitCode, output, JSON.parse(report));
	}

	async #writePullRequestEvent({ fromFork }: RunOptions): Promise<void> {
		const repository = FakeGitHub.REPOSITORY;
		await fs.writeFile(
			this.#path("github-event.json"),
			JSON.stringify({
				pull_request: {
					number: FakeGitHub.NUMBER,
					user: { login: "someone" },
					head: {
						sha: FakeGitHub.HEAD_SHA,
						ref: FakeGitHub.HEAD_REF,
						repo: { full_name: fromFork ? "fork/shop" : repository },
					},
					base: { repo: { full_name: repository } },
				},
			}),
		);
	}

	#path(...segments: string[]): string {
		return path.join(this.directory, ...segments);
	}

	#environment(options: RunOptions): NodeJS.ProcessEnv {
		const env: NodeJS.ProcessEnv = {};
		// Nothing about the outer run may leak into the run being tested.
		for (const [name, value] of Object.entries(process.env)) {
			if (
				!/^(TEST_|PW_|GITHUB_|CI$|FORCE_COLOR$|NO_COLOR$|PLAYWRIGHT_INTENT_MODE$)/.test(
					name,
				)
			) {
				env[name] = value;
			}
		}

		return {
			...env,
			NO_COLOR: "1",
			INTENT_E2E_AGENT_SCRIPT: this.#path("agent-script.json"),
			SHOP_VARIANT: options.shop ?? "baseline",
			...(options.ci && { CI: "true" }),
			...(options.updates && { INTENT_E2E_UPDATES: options.updates }),
			...(options.withoutReporterOptions && {
				INTENT_E2E_NO_REPORTER_OPTIONS: "1",
			}),
			// Each shard would otherwise delete the blob before it.
			...(options.shard && {
				INTENT_E2E_BLOB: "1",
				PWTEST_BLOB_DO_NOT_REMOVE: "1",
			}),
			...(options.withoutStore && { INTENT_E2E_NO_STORE: "1" }),
			...(options.github && {
				GITHUB_ACTIONS: "true",
				GITHUB_API_URL: options.github.url,
				GITHUB_EVENT_NAME: "pull_request",
				GITHUB_EVENT_PATH: this.#path("github-event.json"),
				GITHUB_TOKEN: "delivery-token",
				GITHUB_WORKSPACE: this.directory,
			}),
			...(options.withoutAgent && { INTENT_E2E_NO_AGENT: "1" }),
			...(options.failureContext && {
				INTENT_E2E_FAILURE_CONTEXT: options.failureContext,
			}),
			...(options.generatePrompt && {
				INTENT_E2E_GENERATE_PROMPT: options.generatePrompt,
			}),
			...(options.diagnosePrompt && {
				INTENT_E2E_DIAGNOSE_PROMPT: options.diagnosePrompt,
			}),
			...(options.withoutReporter && { INTENT_E2E_NO_REPORTER: "1" }),
			...(options.mode && { PLAYWRIGHT_INTENT_MODE: options.mode }),
			...(this.#cacheApi && {
				INTENT_E2E_CACHE_URL: this.#cacheApi.url,
				INTENT_E2E_CACHE_TOKEN: options.cacheToken ?? LocalCacheApi.TOKEN,
			}),
		};
	}
}

function spawnPlaywright(
	args: string[],
	cwd: string,
	env: NodeJS.ProcessEnv,
): Promise<{ exitCode: number; output: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, args, { cwd, env });
		let output = "";
		child.stdout.on("data", (chunk) => (output += chunk));
		child.stderr.on("data", (chunk) => (output += chunk));
		child.on("error", reject);
		child.on("close", (code) => resolve({ exitCode: code ?? 1, output }));
	});
}

async function listFiles(directory: string): Promise<string[]> {
	const entries = await fs
		.readdir(directory, { recursive: true, withFileTypes: true })
		.catch(() => []);
	return entries
		.filter((entry) => entry.isFile())
		.map((entry) =>
			path.relative(directory, path.join(entry.parentPath, entry.name)),
		)
		.sort();
}

interface JsonSuite {
	specs?: JsonSpec[];
	suites?: JsonSuite[];
}

interface JsonSpec {
	title: string;
	tests: {
		status: TestResultSummary["outcome"];
		results: {
			status: string;
			errors: { message?: string }[];
			error?: { snippet?: string };
			attachments: { name: string; path?: string; body?: string }[];
			annotations?: { type: string; description?: string }[];
		}[];
	}[];
}

const CHANGE_LINE =
	/^ {2}\.intent\/(.+) \((write|delete), (repair|generate|regenerate)\)(?:: (.*))?$/;

function readReportedChanges(output: string): ReportedChanges {
	const lines = output.split("\n");
	const section = (heading: string): string[] => {
		const start = lines.findIndex((line) =>
			line.startsWith(`[intent] ${heading}`),
		);
		if (start === -1) return [];
		const rest = lines.slice(start + 1);
		const end = rest.findIndex((line) => !line.startsWith("  "));
		return end === -1 ? rest : rest.slice(0, end);
	};
	const changes = (heading: string): ReportedChange[] =>
		section(heading).map((line) => {
			const match = CHANGE_LINE.exec(line);
			if (!match) throw new Error(`Can't read this change: ${line}`);
			const [, key = "", kind = "", cause = "", reason] = match;
			return { key, kind, cause, ...(reason && { reason }) };
		});

	return {
		passed: changes("Step changes from passing tests"),
		failed: changes("Step changes from failing tests"),
		diagnoses: section("Failures the agent left alone").map((line) => {
			const separator = line.indexOf(": ");
			return {
				test: line.slice(2, separator),
				reason: line.slice(separator + 2),
			};
		}),
	};
}

function createRunResult(
	exitCode: number,
	output: string,
	report: { suites: JsonSuite[] },
): RunResult {
	const specs = report.suites.flatMap(collectSpecs);

	return {
		exitCode,
		output,
		reported: readReportedChanges(output),
		test(title) {
			const test = specs.find((spec) => spec.title === title)?.tests[0];
			if (!test) {
				const known = specs.map((spec) => spec.title).join(", ");
				throw new Error(`No test "${title}". Ran: ${known || "nothing"}.`);
			}
			return {
				outcome: test.status,
				attempts: test.results.map((result) => result.status),
				errors: test.results.flatMap((result) =>
					result.errors.map((error) => firstLine(error.message)),
				),
				snippets: test.results.flatMap((result) => result.error?.snippet ?? []),
				attachments: test.results.flatMap((result) =>
					result.attachments.map((attachment) => attachment.name),
				),
				changes: test.results.flatMap((result, attempt) =>
					result.attachments.flatMap((attachment) =>
						attachment.name === "intent-change" && attachment.body
							? [
									{
										attempt,
										...JSON.parse(
											Buffer.from(attachment.body, "base64").toString(),
										),
									},
								]
							: [],
					),
				),
				notes: test.results.flatMap((result) =>
					(result.annotations ?? []).flatMap((annotation) =>
						annotation.type === "intent" && annotation.description
							? [annotation.description]
							: [],
					),
				),
				trace(attempt = 0) {
					const trace = test.results[attempt]?.attachments.find(
						(attachment) => attachment.name === "trace",
					);
					if (!trace?.path) throw new Error(`No trace for "${title}".`);
					return readTrace(trace.path);
				},
			};
		},
	};
}

function collectSpecs(suite: JsonSuite): JsonSpec[] {
	return [
		...(suite.specs ?? []),
		...(suite.suites ?? []).flatMap(collectSpecs),
	];
}

function firstLine(message = ""): string {
	return stripVTControlCharacters(message.split("\n")[0] ?? "");
}
