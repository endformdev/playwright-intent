import type { VerifyContext } from "./run-step";

/** Methods returning another Playwright object must keep the same guard. */
const CHAIN = new Set([
	"locator",
	"getByRole",
	"getByTestId",
	"getByText",
	"getByLabel",
	"getByPlaceholder",
	"getByTitle",
	"getByAltText",
	"filter",
	"first",
	"last",
	"nth",
	"and",
	"or",
	"describe",
	"normalize",
	"page",
	"mainFrame",
	"frame",
	"frameLocator",
	"parentFrame",
	"contentFrame",
	"owner",
	"context",
]);

const READ = new Set([
	"url",
	"title",
	"viewportSize",
	"name",
	"content",
	"ariaSnapshot",
	"screenshot",
	"boundingBox",
	"count",
	"innerText",
	"allInnerTexts",
	"textContent",
	"allTextContents",
	"innerHTML",
	"getAttribute",
	"inputValue",
	"isVisible",
	"isHidden",
	"isEnabled",
	"isDisabled",
	"isChecked",
	"isEditable",
	"isClosed",
	"isDetached",
	"description",
	"toString",
	"waitFor",
	"waitForURL",
	"waitForLoadState",
	"consoleMessages",
	"pageErrors",
	"_expect",
	"_expectScreenshot",
]);

const EVALUATE = new Set(["evaluate", "evaluateAll", "evaluateHandle"]);

/**
 * Guard against accidental interactions in generated Playwright code.
 * This isn't a sandbox. The TypeScript itself still runs in the test worker.
 */
function readOnly<T extends object>(target: T): T {
	return new Proxy(target, {
		get(object, key, receiver) {
			if (key === "valueOf") return () => receiver;
			const value = Reflect.get(object, key);
			if (
				typeof key !== "string" ||
				value === undefined ||
				key === "constructor"
			)
				return value;
			// Playwright's expect uses these to recognise locators and resolve URLs.
			if (key === "_apiName" || key === "_selector" || key === "_frame")
				return value;
			if (key === "_options")
				return { baseURL: (value as { baseURL?: string }).baseURL };
			if (typeof value !== "function")
				throw new Error(
					`intent.verify is read-only. Move ${key} to intent.do.`,
				);
			if (CHAIN.has(key))
				return (...args: unknown[]) => {
					const next = value.apply(object, args);
					if (next instanceof Promise)
						return next.then((value) => value && readOnly(value));
					return next && readOnly(next);
				};
			if (key === "all")
				return async () => (await value.call(object)).map(readOnly);
			if (key === "frames" || key === "childFrames" || key === "pages")
				return () => value.call(object).map(readOnly);
			if (READ.has(key)) return value.bind(object);
			if (EVALUATE.has(key)) {
				throw new Error(
					`intent.verify is read-only and blocks ${key}. Use Playwright read or assertion APIs (like toHaveJSProperty, toHaveCSS, getAttribute, innerText or boundingBox), or return a screenshot for the judge.`,
				);
			}
			throw new Error(`intent.verify is read-only. Move ${key} to intent.do.`);
		},
	});
}

export function verifyContext({
	page,
	expect,
	vars,
}: VerifyContext): VerifyContext {
	return { page: readOnly(page), expect, vars };
}
