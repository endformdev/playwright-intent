import type { LanguageModel, ModelMessage, ToolResultPart, ToolSet } from "ai";
import type {
	AgentSession,
	DiagnoseOutcome,
	DiagnoseTask,
	GenerateOutcome,
	GenerateTask,
	IntentAgent,
} from "./agent";
import { type OtelActiveSpan, withOtelSpan } from "./otel";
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

const MAX_REASONING_CHARS = 4_000;
const MAX_TOOL_SUMMARY_CHARS = 500;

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
	agentName: "intent:generate" | "intent:diagnose";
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
		jsonSchema,
		ToolChoiceViolationError,
		tool,
	} = await import("ai");

	const transcript: string[] = [];
	// Tools have no `execute` handler so `generateText` only covers the model
	// call (traced with `captureFetch: false`), and tool actions run sequentially
	// afterward with normal Playwright and SUT fetch tracing intact.
	const tools: ToolSet = {
		run: tool({
			description: TOOL_TEXT.run.description,
			inputSchema: jsonSchema<{ code: string }>(TOOL_TEXT.run.schema),
			strict: true,
		}),
		...(run.screenshots
			? {
					look: tool({
						description: TOOL_TEXT.look.description,
						inputSchema: jsonSchema<Record<string, never>>(
							TOOL_TEXT.look.schema,
						),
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
	const modelId = modelIdFor(model);
	const providerName = providerNameFor(model);
	let turns = 0;
	let inputTokens = 0;
	let outputTokens = 0;
	const usage = () =>
		transcript.push(
			`--- ${turns} turns, ${inputTokens} input tokens, ${outputTokens} output tokens`,
		);

	try {
		// Each turn is one model call that runs the tools it asks for, with the
		// conversation carried over. Only a lone end tool ends the task.
		let toolChoice = toolChoiceFor(model);
		while (turns < run.maxTurns) {
			turns += 1;
			const result = await withOtelSpan(
				`chat ${modelId}`,
				async (span) => {
					try {
						const modelResult = await Promise.race([
							generateText({
								model,
								instructions: run.instructions,
								messages,
								tools,
								toolChoice,
								abortSignal: timeout,
								providerOptions: ONE_TOOL_CALL_PER_TURN,
							}),
							timedOut,
						]);
						recordModelTurnSpan(span, modelResult);
						return modelResult;
					} catch (error) {
						if (!ToolChoiceViolationError.isInstance(error)) throw error;
						span.setAttribute(
							"playwright_intent.decision",
							"no tool call (tool choice fallback)",
						);
						return null;
					}
				},
				{
					kind: "client",
					captureFetch: false,
					attributes: {
						"gen_ai.operation.name": "chat",
						"gen_ai.provider.name": providerName,
						"gen_ai.request.model": modelId,
						"gen_ai.agent.name": run.agentName,
						"playwright_intent.turn": turns,
					},
				},
			);
			if (!result) {
				// Some OpenAI-compatible servers ignore the tool choice. Stop
				// forcing it, and ask instead.
				toolChoice = "auto";
				transcript.push("--- answered without a tool");
				messages.push({ role: "user", content: LOOP_TEXT.noToolCall });
				continue;
			}
			inputTokens += result.usage.inputTokens ?? 0;
			outputTokens += result.usage.outputTokens ?? 0;
			messages.push(...result.response.messages);

			const calls = result.toolCalls;
			// Invalid calls (unknown tool name or malformed input) are already
			// answered with a tool-error in result.response.messages by the AI SDK.
			const validCalls = calls.filter((call) => !call.invalid);
			const ends = validCalls.filter(
				({ toolName }) => toolName in run.endTools,
			);
			const [endCall] = ends;
			if (endCall && calls.length === 1) {
				usage();
				transcript.push(
					`--- ${endCall.toolName}\n${JSON.stringify(endCall.input, null, 2)}`,
				);
				return {
					end: { name: endCall.toolName, input: endCall.input },
					transcript,
				};
			}

			if (calls.length === 0) {
				transcript.push(`--- answered without a tool\n${result.text}`);
				messages.push({ role: "user", content: LOOP_TEXT.noToolCall });
				continue;
			}

			// A turn's calls run one at a time, in order. Once a `run` fails, the
			// turn's later ones were written for a page that isn't there.
			let failedRunThisTurn = false;
			const toolResults: ToolResultPart[] = [];
			for (const call of calls) {
				if (call.invalid) continue;
				if (call.toolName === "run") {
					const { code } = call.input as { code: string };
					if (failedRunThisTurn) {
						transcript.push(`--- run skipped\n${code}`);
						toolResults.push({
							type: "tool-result",
							toolCallId: call.toolCallId,
							toolName: call.toolName,
							output: { type: "text", value: LOOP_TEXT.skippedAfterFailure },
						});
						continue;
					}
					// Stays set if `run` itself throws.
					failedRunThisTurn = true;
					try {
						const runResult = await Promise.race([session.run(code), timedOut]);
						failedRunThisTurn = !runResult.ok;
						const output = formatRunResult(runResult);
						transcript.push(`--- run\n${code}\n--- result\n${output}`);
						toolResults.push({
							type: "tool-result",
							toolCallId: call.toolCallId,
							toolName: call.toolName,
							output: { type: "text", value: output },
						});
					} catch (error) {
						if (timeout.aborted) throw error;
						const message =
							error instanceof Error ? error.message : String(error);
						transcript.push(`--- run\n${code}\n--- error\n${message}`);
						toolResults.push({
							type: "tool-result",
							toolCallId: call.toolCallId,
							toolName: call.toolName,
							output: { type: "error-text", value: message },
						});
					}
				} else if (call.toolName === "look") {
					try {
						const observation = await Promise.race([
							session.observe(),
							timedOut,
						]);
						transcript.push("--- look");
						const screenshot =
							observation.screenshot?.toString("base64") ?? null;
						toolResults.push({
							type: "tool-result",
							toolCallId: call.toolCallId,
							toolName: call.toolName,
							output: {
								type: "content",
								value: [
									{ type: "text", text: formatObservation(observation) },
									...(screenshot
										? [
												{
													type: "file" as const,
													mediaType: "image/png",
													data: {
														type: "data" as const,
														data: screenshot,
													},
												},
											]
										: []),
								],
							},
						});
					} catch (error) {
						if (timeout.aborted) throw error;
						const message =
							error instanceof Error ? error.message : String(error);
						transcript.push(`--- look\n--- error\n${message}`);
						toolResults.push({
							type: "tool-result",
							toolCallId: call.toolCallId,
							toolName: call.toolName,
							output: { type: "error-text", value: message },
						});
					}
				} else if (call.toolName in run.endTools) {
					toolResults.push({
						type: "tool-result",
						toolCallId: call.toolCallId,
						toolName: call.toolName,
						output: { type: "text", value: LOOP_TEXT.endWithOtherCalls },
					});
				}
			}

			if (ends.length > 0) {
				// It decided before seeing what its other calls did.
				transcript.push(
					`--- ignored ${ends.map(({ toolName }) => toolName).join(", ")}, called with other tools`,
				);
			}
			if (toolResults.length > 0) {
				const last = messages.at(-1);
				if (last?.role === "tool") {
					messages[messages.length - 1] = {
						role: "tool",
						content: [...last.content, ...toolResults],
					};
				} else {
					messages.push({ role: "tool", content: toolResults });
				}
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
		agentName: "intent:generate",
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
		agentName: "intent:diagnose",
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

function recordModelTurnSpan(
	span: OtelActiveSpan,
	result: {
		response?: { id?: string; modelId?: string };
		usage: { inputTokens?: number; outputTokens?: number };
		finishReason?: string;
		reasoningText?: string;
		text?: string;
		toolCalls: Array<{ toolCallId: string; toolName: string; input: unknown }>;
	},
): void {
	const reasoningParts = [result.reasoningText, result.text]
		.map((part) => part?.trim())
		.filter((part): part is string => Boolean(part));
	const reasoning =
		reasoningParts.length > 0
			? truncate(reasoningParts.join("\n\n"), MAX_REASONING_CHARS)
			: undefined;

	const decision =
		result.toolCalls.length > 0
			? result.toolCalls.map(({ toolName }) => toolName).join(", ")
			: "no tool call";

	const responseModel = result.response?.modelId?.trim() || undefined;
	const responseId = result.response?.id?.trim() || undefined;

	span.setAttributes({
		"gen_ai.response.model": responseModel,
		"gen_ai.response.id": responseId,
		"gen_ai.response.finish_reasons": result.finishReason
			? [result.finishReason]
			: undefined,
		"gen_ai.usage.input_tokens": result.usage.inputTokens,
		"gen_ai.usage.output_tokens": result.usage.outputTokens,
		"playwright_intent.decision": decision,
		"playwright_intent.reasoning": reasoning,
	});

	for (const call of result.toolCalls) {
		span.addEvent("gen_ai.tool.call", {
			"gen_ai.tool.name": call.toolName,
			"gen_ai.tool.call.id": call.toolCallId,
			"playwright_intent.tool.summary": summarizeToolCall(
				call.toolName,
				call.input,
			),
		});
	}
}

function summarizeToolCall(
	toolName: string,
	input: unknown,
): string | undefined {
	if (!input || typeof input !== "object") {
		return undefined;
	}
	const record = input as Record<string, unknown>;
	if (toolName === "run" && typeof record.code === "string") {
		return truncate(record.code.trim(), MAX_TOOL_SUMMARY_CHARS);
	}
	if (toolName === "look") {
		return undefined;
	}
	if (
		(toolName === "finish" || toolName === "repair") &&
		typeof record.code === "string"
	) {
		const reason =
			typeof record.reason === "string" && record.reason.trim()
				? `${record.reason.trim()}\n`
				: "";
		return truncate(`${reason}${record.code.trim()}`, MAX_TOOL_SUMMARY_CHARS);
	}
	if (toolName === "regenerate" && Array.isArray(record.steps)) {
		const steps = record.steps.filter(
			(step): step is string => typeof step === "string",
		);
		const reason =
			typeof record.reason === "string" && record.reason.trim()
				? `: ${record.reason.trim()}`
				: "";
		return truncate(`${steps.join(", ")}${reason}`, MAX_TOOL_SUMMARY_CHARS);
	}
	if (toolName === "fail" && typeof record.reason === "string") {
		return truncate(record.reason.trim(), MAX_TOOL_SUMMARY_CHARS);
	}
	const serialized = JSON.stringify(input);
	return serialized && serialized !== "{}"
		? truncate(serialized, MAX_TOOL_SUMMARY_CHARS)
		: undefined;
}

function truncate(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	return `${text.slice(0, maxChars - 1)}…`;
}

export function modelIdFor(model: LanguageModel): string {
	return typeof model === "string" ? model : model.modelId;
}

/**
 * Maps an AI SDK model to an OpenTelemetry `gen_ai.provider.name` value, using
 * well-known GenAI semantic convention names when applicable.
 */
export function providerNameFor(model: LanguageModel): string {
	if (typeof model === "string") {
		const prefix = model.includes("/") ? model.split("/")[0] : "";
		return normalizeProviderName(prefix || "gateway");
	}
	return normalizeProviderName(model.provider);
}

function normalizeProviderName(provider: string): string {
	const lower = provider.toLowerCase();
	if (lower === "openai" || lower.startsWith("openai.")) return "openai";
	if (lower === "anthropic" || lower.startsWith("anthropic.")) {
		return "anthropic";
	}
	if (lower.startsWith("google.vertex")) return "gcp.vertex_ai";
	if (lower === "google" || lower.startsWith("google.generative-ai")) {
		return "gcp.gen_ai";
	}
	if (lower.includes("bedrock")) return "aws.bedrock";
	if (lower.startsWith("azure")) return "azure.ai.openai";
	return lower.split(".")[0] || provider;
}

/**
 * Newer Claude models reject a forced tool choice, and the AI SDK warns on
 * every call when it falls back to `auto` for them. So every Claude model gets
 * `auto`, and `runAgent` asks again when a turn has no tool call.
 */
function toolChoiceFor(model: LanguageModel): "required" | "auto" {
	return /claude/i.test(modelIdFor(model)) ? "auto" : "required";
}

/** Where the key comes from, for the providers `init` sets up. */
function keyFor(model: LanguageModel): string {
	if (typeof model === "string") return "AI_GATEWAY_API_KEY";
	const { provider } = model;
	if (provider === "gateway") return "AI_GATEWAY_API_KEY";
	if (provider.startsWith("openai.")) return "OPENAI_API_KEY";
	if (provider.startsWith("anthropic.")) return "ANTHROPIC_API_KEY";
	// Not `google.vertex`, which reads other credentials.
	if (provider.startsWith("google.generative-ai")) {
		return "GOOGLE_GENERATIVE_AI_API_KEY";
	}
	return `the credentials for the ${provider} provider`;
}
