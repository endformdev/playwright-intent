import type { LanguageModel, ModelMessage, ToolSet } from "ai";
import type {
	AgentSession,
	DiagnoseOutcome,
	DiagnoseTask,
	GenerateOutcome,
	GenerateTask,
	IntentAgent,
} from "./agent";
import {
	defaultPrompts,
	describeFailure,
	describeTask,
	formatObservation,
	formatRunResult,
	type IntentPrompts,
	LOOP_TEXT,
	TOOL_TEXT,
	type ToolText,
} from "./prompts";

export interface AiSdkAgentOptions {
	prompts?: Partial<IntentPrompts>;
	/** Whether `look` is offered, with a screenshot of the page. */
	screenshots?: boolean;
}

/** The built-in agent. `ai` loads lazily, so replaying never needs the peer. */
export function createAiSdkAgent(
	model: LanguageModel,
	options: AiSdkAgentOptions = {},
): IntentAgent {
	const generateInstructions =
		options.prompts?.generate ?? defaultPrompts.generate;
	const diagnoseInstructions =
		options.prompts?.diagnose ?? defaultPrompts.diagnose;
	const screenshots = options.screenshots ?? true;

	return {
		generate: (task, session) =>
			generate(model, screenshots, generateInstructions, task, session),
		diagnose: (task, session) =>
			diagnose(model, screenshots, diagnoseInstructions, task, session),
	};
}

/**
 * Asks every provider that has a switch for it to make one tool call per turn,
 * so `run` has returned before the agent decides what to do next. Providers
 * without one, like Google, can still batch calls, and `runAgent` runs those
 * one at a time.
 */
const ONE_TOOL_CALL_PER_TURN = {
	openai: { parallelToolCalls: false },
	anthropic: { disableParallelToolUse: true },
};

interface Run {
	instructions: string;
	prompt: string;
	maxTurns: number;
	timeoutMs: number;
	screenshots: boolean;
	/** Tools that end the task. They run nothing: the call is the answer. */
	endTools: Record<string, ToolText>;
}

interface AgentRun {
	/** The end tool the agent called, or a `fail` saying what stopped it. */
	end: { name: string; input: unknown };
	transcript: string[];
}

async function runAgent(
	model: LanguageModel,
	session: AgentSession,
	run: Run,
): Promise<AgentRun> {
	const {
		APICallError,
		generateText,
		isStepCount,
		jsonSchema,
		ToolChoiceViolationError,
		tool,
	} = await import("ai");

	const transcript: string[] = [];
	// A turn's calls run one at a time, in order. Once a `run` fails, the
	// turn's later ones were written for a page that isn't there.
	let failedRunThisTurn = false;
	const tools: ToolSet = {
		run: tool({
			description: TOOL_TEXT.run.description,
			inputSchema: jsonSchema<{ code: string }>(TOOL_TEXT.run.schema),
			strict: true,
			execute: async ({ code }) => {
				if (failedRunThisTurn) {
					transcript.push(`--- run skipped\n${code}`);
					return LOOP_TEXT.skippedAfterFailure;
				}
				// Stays set if `run` itself throws.
				failedRunThisTurn = true;
				const result = await session.run(code);
				failedRunThisTurn = !result.ok;
				const output = formatRunResult(result);
				transcript.push(`--- run\n${code}\n--- result\n${output}`);
				return output;
			},
		}),
		...(run.screenshots
			? {
					look: tool({
						description: TOOL_TEXT.look.description,
						inputSchema: jsonSchema<Record<string, never>>(
							TOOL_TEXT.look.schema,
						),
						execute: async () => {
							const observation = await session.observe();
							transcript.push("--- look");
							return {
								text: formatObservation(observation),
								screenshot: observation.screenshot?.toString("base64") ?? null,
							};
						},
						toModelOutput: ({ output }) => ({
							type: "content",
							value: [
								{ type: "text", text: output.text },
								...(output.screenshot
									? [
											{
												type: "file" as const,
												mediaType: "image/png",
												data: {
													type: "data" as const,
													data: output.screenshot,
												},
											},
										]
									: []),
							],
						}),
					}),
				}
			: {}),
		...Object.fromEntries(
			Object.entries(run.endTools).map(([name, { description, schema }]) => [
				name,
				tool({ description, inputSchema: jsonSchema(schema), strict: true }),
			]),
		),
	};

	const stop = (reason: string): AgentRun => {
		transcript.push(`--- stopped\n${reason}`);
		return { end: { name: "fail", input: { reason } }, transcript };
	};
	const timeout = AbortSignal.timeout(run.timeoutMs);
	// The signal doesn't interrupt a tool, and `run` can execute code that hangs.
	const timedOut = new Promise<never>((_, reject) => {
		timeout.addEventListener("abort", () => reject(timeout.reason));
	});

	const messages: ModelMessage[] = [{ role: "user", content: run.prompt }];
	let turns = 0;
	let inputTokens = 0;
	let outputTokens = 0;
	const usage = () =>
		transcript.push(
			`--- ${turns} turns, ${inputTokens} input tokens, ${outputTokens} output tokens`,
		);

	try {
		// Each pass ends when the agent calls an end tool, answers without a
		// tool, or runs out of turns. Only a lone end tool ends the task.
		let toolChoice = toolChoiceFor(model);
		while (turns < run.maxTurns) {
			let result: Awaited<ReturnType<typeof generateText<ToolSet>>>;
			try {
				result = await Promise.race([
					generateText({
						model,
						instructions: run.instructions,
						messages,
						tools,
						toolChoice,
						stopWhen: isStepCount(run.maxTurns - turns),
						abortSignal: timeout,
						providerOptions: ONE_TOOL_CALL_PER_TURN,
						// Every call acts on the same live page.
						toolCallConcurrency: 1,
						onStepStart: () => {
							failedRunThisTurn = false;
						},
					}),
					timedOut,
				]);
			} catch (error) {
				if (!ToolChoiceViolationError.isInstance(error)) throw error;
				// Some OpenAI-compatible servers ignore the tool choice. Stop
				// forcing it, and ask instead.
				toolChoice = "auto";
				turns += 1;
				transcript.push("--- answered without a tool");
				messages.push({ role: "user", content: LOOP_TEXT.noToolCall });
				continue;
			}
			turns += result.steps.length;
			inputTokens += result.totalUsage.inputTokens ?? 0;
			outputTokens += result.totalUsage.outputTokens ?? 0;
			messages.push(...result.response.messages);

			const calls = result.steps.at(-1)?.toolCalls ?? [];
			const ends = calls.filter(({ toolName }) => toolName in run.endTools);
			const [call] = ends;
			if (call && calls.length === 1) {
				usage();
				transcript.push(
					`--- ${call.toolName}\n${JSON.stringify(call.input, null, 2)}`,
				);
				return { end: { name: call.toolName, input: call.input }, transcript };
			}
			if (ends.length > 0) {
				// It decided before seeing what its other calls did.
				transcript.push(
					`--- ignored ${ends.map(({ toolName }) => toolName).join(", ")}, called with other tools`,
				);
				messages.push({
					role: "tool",
					content: ends.map(({ toolCallId, toolName }) => ({
						type: "tool-result",
						toolCallId,
						toolName,
						output: { type: "text", value: LOOP_TEXT.endWithOtherCalls },
					})),
				});
			} else if (calls.length === 0) {
				transcript.push(`--- answered without a tool\n${result.text}`);
				messages.push({ role: "user", content: LOOP_TEXT.noToolCall });
			}
		}
		usage();
		return stop(`The agent didn't finish within ${run.maxTurns} turns.`);
	} catch (error) {
		usage();
		if (timeout.aborted) {
			return stop(
				`The agent didn't finish within ${run.timeoutMs / 1_000} seconds.`,
			);
		}
		const message = error instanceof Error ? error.message : String(error);
		const status = APICallError.isInstance(error)
			? error.statusCode
			: undefined;
		const hint =
			status === 401 || status === 403 ? ` Check ${keyFor(model)}.` : "";
		return stop(`The model call failed: ${message}${hint}`);
	}
}

async function generate(
	model: LanguageModel,
	screenshots: boolean,
	instructions: string,
	task: GenerateTask,
	session: AgentSession,
): Promise<GenerateOutcome> {
	const { end, transcript: lines } = await runAgent(model, session, {
		instructions,
		prompt: describeTask(task),
		maxTurns: task.limits.maxTurns,
		timeoutMs: task.limits.timeoutMs,
		screenshots,
		endTools: { finish: TOOL_TEXT.finish, fail: TOOL_TEXT.failStep },
	});
	const transcript = lines.join("\n");

	if (end.name === "finish") {
		const { code, page } = end.input as {
			code: string;
			page: "ready" | "dirty";
		};
		return { status: "solved", code, page, transcript };
	}
	const { reason } = end.input as { reason: string };
	return { status: "failed", message: reason, transcript };
}

async function diagnose(
	model: LanguageModel,
	screenshots: boolean,
	instructions: string,
	task: DiagnoseTask,
	session: AgentSession,
): Promise<DiagnoseOutcome> {
	const observation = await session.observe();
	const { end, transcript: lines } = await runAgent(model, session, {
		instructions,
		prompt: `${describeFailure(task)}\n\nThe page now:\n${formatObservation(observation)}`,
		maxTurns: task.limits.maxTurns,
		timeoutMs: task.limits.timeoutMs,
		screenshots,
		endTools: {
			...(task.location === "step" ? { repair: TOOL_TEXT.repair } : {}),
			regenerate: TOOL_TEXT.regenerate,
			fail: TOOL_TEXT.fail,
		},
	});
	const transcript = lines.join("\n");

	switch (end.name) {
		case "repair": {
			const input = end.input as {
				code: string;
				page: "ready" | "dirty";
				reason: string;
			};
			return { action: "repair", ...input, transcript };
		}
		case "regenerate": {
			const input = end.input as { steps: string[]; reason: string };
			return { action: "regenerate", ...input, transcript };
		}
		default: {
			const { reason } = end.input as { reason: string };
			return { action: "fail", reason, transcript };
		}
	}
}

/**
 * Claude models don't take a forced tool choice, and the AI SDK warns on every
 * call when it falls back. `runAgent` asks again when a turn has no tool call.
 */
function toolChoiceFor(model: LanguageModel): "required" | "auto" {
	const id = typeof model === "string" ? model : model.modelId;
	return /claude/i.test(id) ? "auto" : "required";
}

/** Where the key comes from, for the providers `init` sets up. */
function keyFor(model: LanguageModel): string {
	if (typeof model === "string") return "AI_GATEWAY_API_KEY";
	const provider = model.provider.split(".")[0];
	switch (provider) {
		case "gateway":
			return "AI_GATEWAY_API_KEY";
		case "openai":
			return "OPENAI_API_KEY";
		case "anthropic":
			return "ANTHROPIC_API_KEY";
		case "google":
			return "GOOGLE_GENERATIVE_AI_API_KEY";
		default:
			return `the key for the ${provider} provider`;
	}
}
