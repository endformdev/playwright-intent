import { expect, test } from "vitest";
import { lineInStack } from "../src/fixture/test-file";
import { invalidateStep, stepModuleUrl } from "../src/loader/step-loader";

test("re-imports changed steps and still finds the source line", () => {
	const file = "/project/.intent/test/verify-cart.ts";
	const first = stepModuleUrl(file);
	invalidateStep(file);
	const next = stepModuleUrl(file);
	expect(next).not.toBe(first);
	expect(stepModuleUrl(file)).toBe(next);
	expect(lineInStack(`at execute (${next}:9:3)`, file)).toBe(9);
});
