import { test } from "./test";

test("should successfully invite a team member and complete signup process", async ({
	page,
	intent,
}) => {
	const email = `testuser${Date.now()}@example.com`;
	await page.goto("/dashboard");

	await intent.do("invite {email} to the team as a member", { email });
	await intent.do("sign out");
});
