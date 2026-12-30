import { expect, test } from "vitest";
import {
	actedBeforeLine,
	parseStepBody,
	parseStepHeader,
	renderStepFile,
} from "../src/step/step-file";

test("renders a step that can be read back", () => {
	const source = renderStepFile({
		kind: "do",
		intent: 'say "hi"',
		test: "cart > guest",
		code: "await page.goto('/');\n\nawait page.reload();",
	});

	expect(source).toMatchInlineSnapshot(`
		"// do: "say \\"hi\\""
		// test: "cart > guest"
		import type { StepContext } from "playwright-intent";

		export default async function ({ page, context, request, expect, vars }: StepContext) {
			await page.goto('/');

			await page.reload();
		}
		"
	`);
	expect(parseStepHeader(source)).toEqual({
		kind: "do",
		intent: 'say "hi"',
		test: "cart > guest",
	});
});

test("returns null for a file without a header", () => {
	expect(parseStepHeader("export default async function () {}")).toBeNull();
});

test("reads back the statements it rendered", () => {
	const code = 'await page.click("a");\n\nawait expect(page).toHaveURL("/");';

	expect(
		parseStepBody(renderStepFile({ kind: "do", intent: "i", test: "t", code }))
			.code,
	).toBe(code);
});

const FOUR_LINES = [
	"const link = page.getByRole('link');",
	"await expect(link).toBeVisible();",
	"await link.click();",
	"await expect(page).toHaveURL('/next');",
].join("\n");

test("nothing acted when only reads came before the failure", () => {
	expect(actedBeforeLine(FOUR_LINES, 0)).toBe(false);
	expect(actedBeforeLine(FOUR_LINES, 2)).toBe(false);
});

test("something acted when an action came before the failure", () => {
	expect(actedBeforeLine(FOUR_LINES, 3)).toBe(true);
});

test("a failing line with several statements counts as acting", () => {
	const code = "await a.click(); await expect(b).toBeVisible();";

	expect(actedBeforeLine(code, 0)).toBe(true);
});

test("reads a formatted verification and locates its first line", () => {
	const step = {
		kind: "verify" as const,
		intent: "check",
		test: "shop",
		code: "return await page.title();",
	};
	const source = renderStepFile(step).replace(
		"{ page, expect, vars }",
		"{\n  page,\n  expect,\n  vars,\n}",
	);
	expect(parseStepHeader(source)).toEqual({
		kind: "verify",
		intent: "check",
		test: "shop",
	});
	const { code, codeLine } = parseStepBody(source);
	expect(code).toBe(step.code);
	expect(source.split("\n")[codeLine]?.trim()).toBe(step.code);
	expect(parseStepBody(source.slice(0, -2)).code).toBe("");
});
