import { expect, test } from "vitest";
import { evidenceContent } from "../src/agent/judge";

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
