import { expect, test } from "./fixtures";

test.describe("checkout", () => {
	test("guest buys a shirt", async ({ page, intent }) => {
		await page.goto("/");

		await intent.do("add the blue shirt to the cart");
		await intent.do("go to checkout");
		await intent.do("pay as {email}", { email: "guest@example.com" });

		await expect(
			page.getByRole("heading", { name: "Thank you" }),
		).toBeVisible();
	});
});
