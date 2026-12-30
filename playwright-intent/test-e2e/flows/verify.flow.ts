import { renderStepFile } from "../../src/step/step-file";
import { expect, flow } from "../harness/flow";
import type { Project } from "../harness/project";
import type { ModelTurn } from "../project/scripted-model";

const file = "tests/verify.spec.ts";
const files = [file];
const name = "shop";
const criterion = "the shop has a welcoming heading";
const key =
	"tests/verify.spec.ts/shop/verify-the-shop-has-a-welcoming-heading.ts";
const heading = 'page.getByRole("heading")';
const pass = { verdict: { verdict: "pass", reason: "A welcoming greeting." } };
const fail = { verdict: { verdict: "fail", reason: "Only a title." } };
const wait = { verdict: { verdict: "wait", reason: "Still loading." } };

async function setup(
	project: Project,
	body = `await intent.verify("${criterion}");`,
) {
	await project.writeFile(
		file,
		`import { test } from "./fixtures";
test("${name}", async ({ page, intent }) => {
 await page.goto("/");
 ${body}
});`,
	);
}

function cached(code: string) {
	return renderStepFile({
		kind: "verify",
		intent: criterion,
		test: name,
		code,
	});
}

function finish(code: string, page = "ready"): ModelTurn {
	return { tool: "finish", input: { code, page } };
}

flow(
	"do and verify with the same text have independent files and trace steps",
	async ({ project }) => {
		await setup(
			project,
			`await intent.do("shop");
 await intent.verify("shop");`,
		);
		await project.scriptModel({
			turns: [
				finish('return "ignored";'),
				finish(`await expect(page).toHaveURL("/");
  await expect(${heading}.first()).toHaveText("Shop");`),
			],
		});
		const first = await project.run({ files });
		expect(first.exitCode, first.output).toBe(0);
		expect(await project.stepFiles()).toEqual([
			"tests/verify.spec.ts/shop/do-shop.ts",
			"tests/verify.spec.ts/shop/verify-shop.ts",
		]);
		const replay = await project.run({ files, mode: "no-model" });
		expect(replay.exitCode, replay.output).toBe(0);
		const titles = replay
			.test(name)
			.trace()
			.actions.map((action) => action.title);
		expect(titles).toContain("intent.do: shop");
		expect(titles).toContain("intent.verify: shop");
		expect(await project.modelCalls()).toHaveLength(2);
	},
);

flow(
	"the generated assertion must actually pass on the first attempt",
	async ({ project }) => {
		await setup(project);
		await project.scriptModel({
			turns: [finish(`await expect(${heading}).toHaveText("Welcome");`)],
		});
		const run = await project.run({ files, updates: "propose" });
		expect(run.exitCode).toBe(1);
		expect(run.test(name).errors[0]).toContain("toHaveText(expected) failed");
		expect(run.test(name).attachments).toContain(
			`attempted verification: ${criterion}`,
		);
		expect(run.test(name).changes).toEqual([]);
		expect(await project.stepFiles()).toEqual([]);
		expect(await project.modelCalls()).toHaveLength(1);
	},
);

flow(
	"a retry regenerates a rejected check and uploads only the passing code",
	async ({ createProject, cacheApi }) => {
		const project = await createProject({ cacheApi });
		await setup(project);
		const code = `await expect(${heading}).toHaveText("Shop");`;
		await project.scriptModel({
			turns: [finish('return "Shop";'), fail, finish(code)],
		});
		const run = await project.run({ files, ci: true, retries: 1 });
		const result = run.test(name);
		expect(result.attempts, run.output).toEqual(["failed", "passed"]);
		expect(result.errors[0]).toContain(fail.verdict.reason);
		expect(result.attachments).toContain(
			`attempted verification: ${criterion}`,
		);
		expect(result.changes).toMatchObject([
			{ attempt: 1, kind: "write", cause: "generate", key },
		]);
		expect(await cacheApi.steps()).toEqual({ [key]: cached(code) });
		expect(await project.modelCalls()).toHaveLength(3);
	},
);

flow("a dirty page cannot validate a new verification", async ({ project }) => {
	await setup(project);
	await project.scriptModel({ turns: [finish('return "Shop";', "dirty")] });
	const run = await project.run({ files });
	expect(run.test(name).errors[0]).toContain("No verification was saved");
	expect(await project.stepFiles()).toEqual([]);
	expect(await project.modelCalls()).toHaveLength(1);
});

flow(
	"a failing soft assertion leaves no verification behind",
	async ({ project }) => {
		await setup(project);
		await project.scriptModel({ turns: [finish("expect.soft(1).toBe(2);")] });
		const run = await project.run({ files });
		expect(run.exitCode).toBe(1);
		expect(run.test(name).attachments).toContain(
			`attempted verification: ${criterion}`,
		);
		expect(await project.stepFiles()).toEqual([]);
	},
);

flow(
	"evidence gets one fresh verdict on generation, replay and refused updates",
	async ({ project }) => {
		await setup(project);
		await project.scriptModel({
			turns: [
				finish(
					`return { title: await ${heading}.innerText(), chart: await ${heading}.screenshot() };`,
				),
				pass,
				fail,
				pass,
			],
		});
		const first = await project.run({ files });
		expect(first.exitCode, first.output).toBe(0);
		expect(first.test(name).attachments).toContain(`judge: ${criterion}`);
		const [generation, judge] = await project.modelCalls();
		expect(generation).toContain("read-only verification");
		expect(judge).toContain("Shop");
		expect(judge).toContain(criterion);
		expect(judge).toContain("image/png");
		expect(judge).not.toContain("fixtures");
		const replay = await project.run({ files, mode: "replay" });
		expect(replay.test(name).errors[0]).toContain(fail.verdict.reason);
		expect((await project.run({ files, updates: "refuse" })).exitCode).toBe(0);
		const blocked = await project.run({ files, mode: "no-model" });
		expect(blocked.test(name).errors[0]).toContain("no-model");
		expect(await project.modelCalls()).toHaveLength(4);
	},
);

flow(
	"a negative judgment on a cached verification never triggers repair",
	async ({ project }) => {
		await setup(project);
		await project.scriptModel({ turns: [finish("return false;"), pass, fail] });
		expect((await project.run({ files })).exitCode).toBe(0);
		const replay = await project.run({ files });
		expect(replay.test(name).errors[0]).toContain(fail.verdict.reason);
		expect(await project.modelCalls()).toHaveLength(3);
	},
);

flow(
	"a malformed verdict is an error",
	async ({ project }) => {
		await setup(project);
		await project.scriptModel({
			turns: [
				finish('return "Shop";'),
				{ verdict: { verdict: "maybe", reason: "invalid" } },
			],
		});
		const run = await project.run({ files });
		expect(run.test(name).errors[0]).toContain("Could not judge");
		expect(await project.stepFiles()).toEqual([]);
		expect(await project.modelCalls()).toHaveLength(2);
	},
);

flow(
	"only a passing repair replaces an existing verification",
	async ({ project }) => {
		await setup(project);
		const original = cached(
			'await expect(page.getByRole("link")).toHaveText("Add blue shirt");',
		);
		await project.writeStep(key, original);
		const code = 'return await page.getByRole("link").innerText();';
		const repair: ModelTurn = {
			tool: "repair",
			input: { code, reason: "Changed link", page: "ready" },
		};
		await project.scriptModel({ turns: [repair, fail, repair, pass] });
		const result = await project.run({
			files,
			shop: "renamed-add-link",
			updates: "propose",
		});
		expect(result.test(name).errors[0], result.output).toContain(
			fail.verdict.reason,
		);
		expect(result.test(name).changes).toEqual([]);
		expect(await project.readStep(key)).toBe(original);
		const next = await project.run({ files, shop: "renamed-add-link" });
		expect(next.exitCode, next.output).toBe(0);
		expect(await project.readStep(key)).toBe(cached(code));
		const calls = await project.modelCalls();
		expect(calls).toHaveLength(4);
		expect(calls[1]).toContain("Buy blue shirt");
	},
);

flow(
	"the guard blocks interaction during exploration, generation and replay",
	async ({ project }) => {
		await setup(project);
		const code =
			'const links = await page.getByRole("link").all(); await links[0].click();';
		await project.scriptModel({
			turns: [
				{
					tool: "run",
					input: { code: 'await page.getByRole("link").first().click();' },
				},
				{
					tool: "run",
					input: { code: "await page.evaluate(() => document.body.remove());" },
				},
				finish(code),
			],
		});
		const first = await project.run({ files });
		expect(first.test(name).errors[0]).toContain("intent.verify is read-only");
		expect(await project.stepFiles()).toEqual([]);
		await project.writeStep(key, cached(code));
		const replay = await project.run({ files, mode: "replay" });
		expect(replay.test(name).errors[0]).toContain("intent.verify is read-only");
		const calls = await project.modelCalls();
		expect(calls[1]).toContain("Move click to intent.do");
		expect(calls[2]).toContain("blocks evaluate");
		expect(calls).toHaveLength(3);
	},
);

flow(
	"intent.on uses the selected page and keeps variables local",
	async ({ project }) => {
		await setup(
			project,
			`const other = await page.context().newPage();
 await intent.on(other).do("show the other heading");
 await intent.on(other).verify("heading is {title}", { title: "Another page" });`,
		);
		await project.scriptModel({
			turns: [
				{
					tool: "run",
					input: { code: 'await page.setContent("<h1>Another page</h1>");' },
				},
				finish('await page.setContent("<h1>Another page</h1>");'),
				finish(`await expect(${heading}).toHaveText(vars.title);`),
			],
		});
		const result = await project.run({ files });
		expect(result.exitCode, result.output).toBe(0);
		expect((await project.run({ files, mode: "no-model" })).exitCode).toBe(0);
	},
);

flow(
	"a judge timeout fails once without involving diagnosis",
	async ({ project }) => {
		await setup(project);
		await project.scriptModel({
			turns: [finish('return "Shop";'), pass, { hangs: true }],
			limits: { timeoutMs: 2_000 },
		});
		expect((await project.run({ files })).exitCode).toBe(0);
		const replay = await project.run({ files, timeout: 1_500 });
		expect(replay.test(name).errors[0]).toContain("Could not judge");
		expect(await project.modelCalls()).toHaveLength(3);
	},
);

flow(
	"model-free runs reject missing steps and never call a configured model",
	async ({ project }) => {
		await setup(project);
		await project.scriptModel({ turns: [] });
		const result = await project.run({ files, mode: "no-model" });
		expect(result.test(name).errors[0]).toContain(
			"PLAYWRIGHT_INTENT_MODE=no-model",
		);
		expect(await project.modelCalls()).toHaveLength(0);
		expect(await project.stepFiles()).toEqual([]);
	},
);

flow(
	"cached evidence requires a model even when updates are refused",
	async ({ project }) => {
		await setup(project);
		await project.scriptAgent({
			generate: {
				[criterion]: [
					{
						outcome: {
							status: "solved",
							code: 'return "Shop";',
							page: "ready",
						},
					},
				],
			},
		});
		const generated = await project.run({ files });
		expect(generated.test(name).errors[0]).toContain(
			"requires use.intentConfig.model",
		);
		expect(await project.stepFiles()).toEqual([]);
		await project.writeStep(key, cached('return "Shop";'));
		const replay = await project.run({ files, updates: "refuse" });
		expect(replay.test(name).errors[0]).toContain(
			"requires use.intentConfig.model",
		);
		expect(await project.agentCalls()).toHaveLength(1);
	},
);

flow(
	"invalid evidence is repairable, and a repaired assertion still has to pass",
	async ({ project }) => {
		await setup(project);
		const invalid = 'return new Map([["heading", "Shop"]]);';
		await project.scriptModel({
			turns: [
				finish(invalid),
				{
					tool: "repair",
					input: {
						code: `await expect(${heading}).toHaveText("Welcome");`,
						reason: "Use a deterministic assertion",
						page: "ready",
					},
				},
			],
		});
		const first = await project.run({ files });
		expect(first.test(name).errors[0]).toContain("Return JSON data");
		expect(await project.stepFiles()).toEqual([]);
		await project.writeStep(key, cached(invalid));
		const second = await project.run({ files });
		expect(second.test(name).errors[0]).toContain(
			"toHaveText(expected) failed",
		);
		expect(await project.readStep(key)).toBe(cached(invalid));
		expect(await project.modelCalls()).toHaveLength(2);
	},
);

flow(
	"exploration previews evidence without decoding screenshot bytes",
	async ({ project }) => {
		await setup(project);
		await project.scriptModel({
			turns: [
				{
					tool: "run",
					input: { code: `return await ${heading}.screenshot();` },
				},
				{ tool: "run", input: { code: `return {title:await page.title()} ;` } },
				finish(`await expect(${heading}).toHaveText("Shop");`),
			],
		});
		const first = await project.run({ files });
		expect(first.exitCode, first.output).toBe(0);
		const calls = await project.modelCalls();
		expect(calls[1]).toMatch(/Returned: \[Buffer, \d+ bytes\]/);
		expect(calls[2]).toContain("title: 'Shop'");
	},
);

flow(
	"regenerate targets only the named method when text is shared",
	async ({ project }) => {
		await setup(
			project,
			'await intent.do("shop"); await intent.verify("shop");',
		);
		await project.scriptModel({
			turns: [
				finish("await expect(page).toHaveTitle('Shop');"),
				finish(
					'await expect(page.getByRole("link")).toHaveText("Add blue shirt");',
				),
				{
					tool: "regenerate",
					input: { steps: ["verify: shop"], reason: "Stale verification" },
				},
			],
		});
		expect((await project.run({ files })).exitCode).toBe(0);
		const result = await project.run({ files, shop: "renamed-add-link" });
		expect(result.exitCode).toBe(1);
		expect(await project.stepFiles()).toEqual([
			"tests/verify.spec.ts/shop/do-shop.ts",
		]);
	},
);

flow(
	"read-only access survives locator composition and frame or page traversal",
	async ({ project }) => {
		await setup(project);
		const code = `const heading = page.getByRole("heading");
 await expect(page.getByRole("main").filter({has:heading})).toBeVisible();
 await expect(heading.and(page.getByText("Shop"))).toHaveCount(1);
 await expect(page).toHaveTitle("Shop");
 expect(page.frame("absent")).toBeNull();
 const normalized = await heading.normalize();
 expect(String(normalized)).toBeTruthy();
 const attempts = [
  () => normalized.click(),
  () => page.context().pages()[0].reload(),
  () => page.frames()[0].goto("/cart"),
  () => page.frameLocator("iframe").getByRole("button").click(),
  () => page.keyboard.press("Enter"),
  () => page.request.post("/cart"),
 ];
 for (const attempt of attempts) {
  await expect(Promise.resolve().then(attempt)).rejects.toThrow("intent.verify is read-only");
 }`;
		await project.scriptModel({ turns: [finish(code)] });
		const result = await project.run({ files });
		expect(result.exitCode, result.output).toBe(0);
	},
);

flow(
	"the judge receives the template and selected evidence without implicit variables",
	async ({ project }) => {
		await setup(
			project,
			'await intent.verify("the {section} heading is welcoming", {section:"internal"});',
		);
		await project.scriptModel({
			turns: [finish(`return await ${heading}.innerText();`), pass],
		});
		const result = await project.run({ files });
		expect(result.exitCode, result.output).toBe(0);
		const [, judgment] = await project.modelCalls();
		expect(judgment).toContain("{section}");
		expect(judgment).not.toContain("internal");
	},
);

flow(
	"duplicate step text does not trigger diagnosis or delete the earlier step",
	async ({ project }) => {
		await setup(
			project,
			`await intent.verify("shop heading is visible");
 await intent.verify("shop heading is visible");`,
		);
		await project.scriptModel({
			turns: [finish(`await expect(${heading}).toHaveText("Shop");`)],
		});
		const result = await project.run({ files });
		expect(result.exitCode).toBe(1);
		expect(result.test(name).errors[0]).toContain("matches another step");
		expect(await project.modelCalls()).toHaveLength(1);
		expect(await project.stepFiles()).toEqual([
			"tests/verify.spec.ts/shop/verify-shop-heading-is-visible.ts",
		]);
	},
);

flow(
	"read-only verify allows consoleMessages and pageErrors inspection",
	async ({ project }) => {
		await setup(project);
		await project.scriptModel({
			turns: [
				finish(
					`expect(await page.consoleMessages()).toBeDefined();
 expect(await page.pageErrors()).toEqual([]);`,
				),
			],
		});
		const result = await project.run({ files });
		expect(result.exitCode, result.output).toBe(0);
	},
);

flow(
	"a wait verdict re-collects evidence and passes once content finishes loading",
	async ({ project }) => {
		await setup(
			project,
			`await page.setContent('<h1 id="status">Loading...</h1><script>setTimeout(() => { document.getElementById("status").textContent = "Welcome, friend!"; }, 600);</script>');
 await intent.verify("${criterion}");`,
		);
		await project.scriptModel({
			turns: [
				finish('return await page.locator("#status").innerText();'),
				wait,
				pass,
			],
		});
		const result = await project.run({ files });
		expect(result.exitCode, result.output).toBe(0);
		const calls = await project.modelCalls();
		expect(calls).toHaveLength(3);
		expect(calls[1]).toContain("Loading...");
		expect(calls[2]).toContain("Welcome, friend!");
	},
);

flow(
	"a wait verdict whose evidence never changes makes only one judge call before failing",
	async ({ project }) => {
		await setup(
			project,
			`await page.setContent('<h1 id="status">Loading forever...</h1>');
 await intent.verify("${criterion}");`,
		);
		await project.scriptModel({
			turns: [
				finish('return await page.locator("#status").innerText();'),
				wait,
			],
		});
		const result = await project.run({ files });
		expect(result.exitCode).toBe(1);
		expect(result.test(name).errors[0]).toContain(
			"still not ready after waiting",
		);
		expect(await project.modelCalls()).toHaveLength(2);
		expect(await project.stepFiles()).toEqual([]);
	},
);
