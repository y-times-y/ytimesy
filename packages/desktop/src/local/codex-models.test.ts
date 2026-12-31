import { expect, it, vi } from "vitest";
import type { LocalPlanModel } from "../../../../src/domain/local-route.ts";
import { createCodexModels } from "./codex-models.ts";

const HOUR = 60 * 60_000;
const NOW = Date.now();
const part = (value: object) =>
	Buffer.from(JSON.stringify(value)).toString("base64url");
/** A made-up ChatGPT login whose access token ends then. */
const login = (expiresAt: number, account = "acct-1") => {
	const token = `${part({ alg: "none" })}.${part({
		exp: Math.floor(expiresAt / 1000),
		"https://api.openai.com/auth": {
			chatgpt_account_id: account,
			chatgpt_plan_type: "plus",
		},
	})}.sig`;
	return JSON.stringify({
		auth_mode: "chatgpt",
		tokens: {
			id_token: token,
			access_token: token,
			refresh_token: "refresh",
			account_id: account,
		},
	});
};
const catalog = (...slugs: string[]) =>
	Response.json({
		models: slugs.map((slug, priority) => ({
			slug,
			display_name: slug,
			priority,
		})),
	});

function setup(key: string | undefined, answer: () => Response) {
	const held = { key, readAt: 0, at: NOW };
	const saved: (readonly LocalPlanModel[])[] = [];
	const fetch = vi.fn<typeof globalThis.fetch>(async () => answer());
	const models = createCodexModels({
		key: () => held.key,
		readAt: () => held.readAt,
		save: (list) => {
			saved.push(list);
			held.readAt = held.at;
		},
		fetch: () => fetch,
		now: () => held.at,
	});
	return { held, saved, fetch, models };
}

it("reads the plan's list again about once a day", async () => {
	const { held, saved, fetch, models } = setup(login(NOW + 90 * HOUR), () =>
		catalog("gpt-6.1-sol", "gpt-6-luna"),
	);
	held.readAt = NOW - 23 * HOUR;
	await models.refresh();
	expect(fetch).not.toHaveBeenCalled();
	held.readAt = NOW - 25 * HOUR;
	await models.refresh();
	expect(saved[0]?.map((model) => model.id)).toEqual([
		"gpt-6.1-sol",
		"gpt-6-luna",
	]);
	await models.refresh();
	expect(fetch).toHaveBeenCalledTimes(1);
});

it("never renews the sign-in: neither when it is about to end, nor when ChatGPT refuses it", async () => {
	const ending = setup(login(NOW + 60_000), () => catalog("gpt-6.1-sol"));
	await ending.models.refresh();
	expect(ending.fetch).not.toHaveBeenCalled();
	// Renewed by a chat: read at the next chance.
	ending.held.key = login(NOW + 10 * HOUR);
	await ending.models.refresh();
	expect(ending.saved).toHaveLength(1);

	const refused = setup(
		login(NOW + 10 * HOUR),
		() => new Response("{}", { status: 401 }),
	);
	await refused.models.refresh();
	// The one read, and no request to the sign-in server.
	expect(refused.fetch.mock.calls.map(([url]) => String(url))).toEqual([
		expect.stringContaining("/codex/models"),
	]);
	expect(refused.saved).toEqual([]);
});

it("keeps the old list when the read fails or lists nothing, and waits a day", async () => {
	for (const answer of [
		() => new Response("{}", { status: 500 }),
		() => new Response("oops"),
		() => catalog(),
		() => {
			throw new TypeError("network");
		},
	]) {
		const { saved, fetch, models } = setup(login(NOW + 90 * HOUR), answer);
		await models.refresh();
		await models.refresh();
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(saved).toEqual([]);
	}
});

it("drops an answer for a login that was replaced or signed out meanwhile", async () => {
	for (const next of [undefined, login(NOW + 10 * HOUR, "acct-2")]) {
		const { held, saved, models } = setup(login(NOW + 10 * HOUR), () => {
			held.key = next;
			return catalog("gpt-6.1-sol");
		});
		await models.refresh();
		expect(saved).toEqual([]);
	}
});
