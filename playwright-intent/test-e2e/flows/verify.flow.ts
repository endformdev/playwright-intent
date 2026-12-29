import { expect, flow } from "../harness/flow";
import type { Project } from "../harness/project";
import type { ModelTurn } from "../project/scripted-model";

const file = "tests/verify.spec.ts";
const files = [file];
const name = "shop";
const criterion = "the shop has a welcoming heading";
const heading = 'page.getByRole("heading")';
const pass = { verdict: { passed: true, reason: "A welcoming greeting." } };
const fail = { verdict: { passed: false, reason: "Only a title." } };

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

function finish(code: string): ModelTurn {
	return { tool: "finish", input: { code, page: "ready" } };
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
		const run = await project.run({ files });
		expect(run.exitCode).toBe(1);
		expect(run.test(name).errors[0]).toContain("toHaveText(expected) failed");
		expect(await project.modelCalls()).toHaveLength(1);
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
	"a malformed verdict is an error, even with a truthy passed field",
	async ({ project }) => {
		await setup(project);
		await project.scriptModel({
			turns: [
				finish('return "Shop";'),
				{ verdict: { passed: "false", reason: "invalid" } },
			],
		});
		const run = await project.run({ files });
		expect(run.test(name).errors[0]).toContain("Could not judge");
		expect(await project.modelCalls()).toHaveLength(2);
	},
);

flow(
	"a repaired verification runs its new code and judges the result",
	async ({ project }) => {
		await setup(project);
		await project.scriptModel({
			turns: [
				finish(
					'await expect(page.getByRole("link")).toHaveText("Add blue shirt");',
				),
				{
					tool: "repair",
					input: {
						code: 'return await page.getByRole("link").innerText();',
						reason: "Changed link",
						page: "ready",
					},
				},
				fail,
			],
		});
		expect((await project.run({ files })).exitCode).toBe(0);
		const result = await project.run({ files, shop: "renamed-add-link" });
		expect(result.test(name).errors[0], result.output).toContain(
			fail.verdict.reason,
		);
		const calls = await project.modelCalls();
		expect(calls).toHaveLength(3);
		expect(calls[2]).toContain("Buy blue shirt");
	},
);

flow(
	"the guard blocks interaction during exploration, generation and replay",
	async ({ project }) => {
		await setup(project);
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
				finish(
					'const links = await page.getByRole("link").all(); await links[0].click();',
				),
			],
		});
		const first = await project.run({ files });
		expect(first.test(name).errors[0]).toContain("intent.verify is read-only");
		const replay = await project.run({ files, mode: "replay" });
		expect(replay.test(name).errors[0]).toContain("intent.verify is read-only");
		const calls = await project.modelCalls();
		expect(calls[1]).toContain("Move click to intent.do");
		expect(calls[2]).toContain("Move evaluate to intent.do");
		expect(calls).toHaveLength(3);
	},
);

flow(
	"intent.on uses the selected page and keeps variables local",
	async ({ project }) => {
		await setup(
			project,
			`const other = await page.context().newPage();
 await other.setContent("<h1>Another page</h1>");
 await intent.on(other).verify("heading is {title}", { title: "Another page" });`,
		);
		await project.scriptModel({
			turns: [finish(`await expect(${heading}).toHaveText(vars.title);`)],
		});
		const result = await project.run({ files });
		expect(result.exitCode, result.output).toBe(0);
		expect((await project.run({ files, mode: "no-model" })).exitCode).toBe(0);
	},
);
