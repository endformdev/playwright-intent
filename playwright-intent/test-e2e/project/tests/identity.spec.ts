import { test } from "./fixtures";

test("repeats an intent", async ({ page, intent }) => {
	await page.goto("/");
	await intent.do("open the cart");
	await intent.do("open the cart");
});

test("repeats an intent in different casing", async ({ page, intent }) => {
	await page.goto("/");
	await intent.do("open the cart");
	await intent.do("Open The Cart");
});

test("forgets a variable", async ({ page, intent }) => {
	await page.goto("/");
	await intent.do("pay as {email}");
});

test("passes an unused variable", async ({ page, intent }) => {
	await page.goto("/");
	await intent.do("open the cart", { email: "guest@example.com" });
});
