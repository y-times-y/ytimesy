import { expect, it, vi } from "vitest";
import type { LocalPlanModel } from "../../../../src/domain/local-route.ts";
import { createGrokModels } from "./grok-models.ts";

const HOUR = 60 * 60_000;
const NOW = 1_800_000_000_000;
const login = (expiresAt: number, accessToken = "access") =>
	JSON.stringify({ accessToken, refreshToken: "refresh", expiresAt });
const listing = (...ids: string[]) =>
	new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }));

function setup(key: string | undefined, answer: () => Response) {
	const held = { key, readAt: 0, at: NOW };
	const saved: (readonly LocalPlanModel[])[] = [];
	const fetch = vi.fn<typeof globalThis.fetch>(async () => answer());
	const models = createGrokModels({
		key: () => held.key,
		readAt: () => held.readAt,
		save: (list) => {
			saved.push(list);
			held.readAt = held.at;
		},
		fetch,
		now: () => held.at,
	});
	return { held, saved, fetch, models };
}

it("asks xAI with this login's own token and keeps what it lists", async () => {
	const { saved, fetch, models } = setup(login(NOW + HOUR), () =>
		listing("grok-4.7", "grok-5-beta"),
	);
	await models.refresh();
	expect(String(fetch.mock.calls[0]?.[0])).toBe("https://api.x.ai/v1/models");
	expect(
		new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization"),
	).toBe("Bearer access");
	expect(saved[0]?.map((model) => model.id).sort()).toEqual([
		"grok-4.7",
		"grok-5-beta",
	]);
});

it("works with an xAI key too", async () => {
	const { fetch, models } = setup("xai-key-1234", () => listing("grok-4.7"));
	await models.refresh();
	expect(
		new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization"),
	).toBe("Bearer xai-key-1234");
});

it("asks once a day, or at once for a new login", async () => {
	const { held, fetch, models } = setup(login(NOW + 72 * HOUR), () =>
		listing("grok-4.7"),
	);
	await models.refresh();
	held.at = NOW + 23 * HOUR;
	await models.refresh();
	expect(fetch).toHaveBeenCalledTimes(1);
	await models.refresh({ now: true });
	expect(fetch).toHaveBeenCalledTimes(2);
	held.at = NOW + 48 * HOUR;
	await models.refresh();
	expect(fetch).toHaveBeenCalledTimes(3);
});

it("never renews a sign-in: an expired token waits for the next chat", async () => {
	const { held, fetch, models } = setup(login(NOW - 1), () =>
		listing("grok-4.7"),
	);
	await models.refresh();
	expect(fetch).not.toHaveBeenCalled();
	held.key = login(NOW + HOUR, "renewed");
	await models.refresh();
	expect(fetch).toHaveBeenCalledTimes(1);
});

it("keeps the old list when xAI refuses, fails or lists no Grok model", async () => {
	for (const answer of [
		() => new Response("{}", { status: 403 }),
		() => new Response("oops"),
		() => listing(),
		() => listing("something-else"),
		() => {
			throw new TypeError("network");
		},
	]) {
		const { saved, fetch, models } = setup(login(NOW + HOUR), answer);
		await models.refresh();
		await models.refresh();
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(saved).toEqual([]);
	}
});

it("drops an answer for a login that was replaced meanwhile", async () => {
	const { held, saved, models } = setup(login(NOW + HOUR), () => {
		held.key = "xai-another-key";
		return listing("grok-4.7", "grok-5-beta");
	});
	await models.refresh();
	expect(saved).toEqual([]);
});
