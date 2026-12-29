import { expect, test } from "./test";

test("should successfully upgrade from Free to Plus plan", async ({
	page,
	intent,
}) => {
	await page.goto("/dashboard");
	await expect(page.getByText("Current Plan: Free")).toBeVisible();

	await intent.do("go to the pricing page and choose the Plus plan");
	await intent.do("fill in the payment details with a test card", {});
	await intent.do("fill in a billing address in New York");
	await intent.do("complete the purchase");

	await expect(page.getByText("Current Plan: Plus")).toBeVisible();
});
