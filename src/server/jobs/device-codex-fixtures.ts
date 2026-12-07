/** Test fixtures for device-codex (no tests here). */

/** A JWT with the claims ChatGPT puts in its tokens (unsigned: only read). */
export function fakeChatgptToken(input: {
	readonly exp: number;
	readonly account?: string;
	readonly plan?: string;
}) {
	const part = (value: object) =>
		Buffer.from(JSON.stringify(value)).toString("base64url");
	return `${part({ alg: "none" })}.${part({
		exp: Math.floor(input.exp / 1000),
		"https://api.openai.com/auth": {
			chatgpt_account_id: input.account ?? "acct-1",
			chatgpt_plan_type: input.plan ?? "plus",
		},
	})}.sig`;
}
