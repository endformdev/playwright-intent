import type { Step } from "./step-path";

export interface StepHeader extends Step {
	/** The exact test. A mismatch means two tests collided: a loud error. */
	test: string;
}

export interface StepSource extends StepHeader {
	/** The statements the agent produced. */
	code: string;
}

const HEADER = /^\/\/ (do|verify): (.+)\r?\n\/\/ test: (.+)\r?\n/;

/** Blank lines, comments, assertions, and locators kept for later. */
const READ_ONLY_LINE = /^($|\/\/|(await )?expect[.(]|const \w+ = page\.)/;

/** Line numbers in this file are what traces and error snippets show. */
export function renderStepFile({
	kind,
	intent,
	test,
	code,
}: StepSource): string {
	const body = code
		.trim()
		.split("\n")
		.map((line) => (line ? `\t${line}` : line))
		.join("\n");

	const verify = kind === "verify";
	const type = verify ? "VerifyContext" : "StepContext";
	const fields = verify
		? "page, expect, vars"
		: "page, context, request, expect, vars";
	return `// ${kind}: ${JSON.stringify(intent)}
// test: ${JSON.stringify(test)}
import type { ${type} } from "playwright-intent";

export default async function ({ ${fields} }: ${type}) {
${body}
}
`;
}

/** The statements in a step file, undoing what `renderStepFile` added. */
export function parseStepBody(source: string) {
	// Formatters can wrap the destructured parameters onto multiple lines.
	const signature =
		/^export default async function\s*\([^)]*\)\s*\{\r?\n/m.exec(source);
	const end = source.lastIndexOf("\n}");
	if (!signature || end < signature.index + signature[0].length)
		return { code: "", codeLine: 0 };
	const start = signature.index + signature[0].length;
	return {
		code: source.slice(start, end).replace(/^\t/gm, ""),
		// Zero-based, as used by the editor.
		codeLine: source.slice(0, start).split("\n").length - 1,
	};
}

/**
 * Whether anything before a failure could have changed the page. It errs
 * towards yes, because a wrong yes only costs a retry.
 */
export function actedBeforeLine(code: string, failing: number): boolean {
	const lines = code.split("\n");
	if (failing < 0 || failing >= lines.length) return true;
	const statements = (lines[failing] ?? "").split(";").filter((s) => s.trim());

	return (
		statements.length > 1 ||
		lines.slice(0, failing).some((line) => !READ_ONLY_LINE.test(line.trim()))
	);
}

export function parseStepHeader(source: string): StepHeader | null {
	const match = HEADER.exec(source);
	if (!match) return null;
	try {
		return {
			kind: match[1] as Step["kind"],
			intent: JSON.parse(match[2]!) as string,
			test: JSON.parse(match[3]!) as string,
		};
	} catch {
		return null;
	}
}
