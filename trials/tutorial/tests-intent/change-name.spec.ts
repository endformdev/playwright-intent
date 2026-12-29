import { expect, test } from "./test";

test("should change user name in general settings and verify it appears in team members list", async ({
	page,
	intent,
}) => {
	await page.goto("/dashboard");

	await intent.do("open the general settings");
	await intent.do("change my name to {name}", { name: "John Doe" });
	await intent.do("go back to the team settings");

	await expect(page.getByText("John Doe")).toBeVisible();
});
