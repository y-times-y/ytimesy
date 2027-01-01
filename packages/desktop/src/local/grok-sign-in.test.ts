import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	parseXaiLogin,
	XaiLoginExpired,
	xaiLoginJson,
} from "../../../../src/server/jobs/device-xai.ts";
import { createGrokSignIn } from "./grok-sign-in.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = 1_800_000_000_000;

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(START);
});
afterEach(() => vi.useRealTimers());

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status });

/** A sign-in kept in `held.key`, and xAI's answers by what is asked. */
function setup(
	key: string | undefined,
	xai: (form: URLSearchParams) => Response | Promise<Response>,
) {
	const held = { key, signedOut: false, changes: 0, renewals: 0 };
	const asked: URLSearchParams[] = [];
	const grok = createGrokSignIn({
		key: () => held.key,
		save: async (next) => {
			held.key = next;
			held.signedOut = false;
		},
		signedOut: () => held.signedOut,
		endSignIn: async () => {
			held.key = undefined;
			held.signedOut = true;
		},
		changed: () => {
			held.changes++;
		},
		renewed: () => {
			held.renewals++;
		},
		signedIn: () => undefined,
		fetch: async (url, init) => {
			if (String(url).endsWith("/device/code"))
				return json({
					device_code: "device",
					user_code: "ABCD-1234",
					verification_uri: "https://accounts.x.ai/device",
					expires_in: 300,
					interval: 1,
				});
			const form = new URLSearchParams(String(init?.body));
			asked.push(form);
			return xai(form);
		},
		random: () => 0,
	});
	return { held, asked, grok };
}
const login = (input: { renewedAt?: number; expiresAt?: number } = {}) =>
	xaiLoginJson({
		accessToken: "a1",
		refreshToken: "r1",
		expiresAt: input.expiresAt ?? START + 6 * HOUR,
		...(input.renewedAt === undefined ? {} : { renewedAt: input.renewedAt }),
	});
const rotated = () =>
	json({ access_token: "a2", refresh_token: "r2", expires_in: 6 * 3600 });
const rejected = () => json({ error: "invalid_grant" }, 400);

it("signs in with a code approved at xAI, and keeps a sign-in of its own", async () => {
	let approved = false;
	const { held, grok } = setup(undefined, () =>
		approved ? rotated() : json({ error: "authorization_pending" }, 400),
	);
	expect(grok.state()).toEqual({ status: "ready" });
	await grok.signIn();
	expect(grok.state()).toEqual({
		status: "pending",
		userCode: "ABCD-1234",
		verificationUrl: "https://accounts.x.ai/device",
	});
	await vi.advanceTimersByTimeAsync(10_000);
	expect(held.key).toBeUndefined();
	approved = true;
	await vi.advanceTimersByTimeAsync(5_000);
	expect(parseXaiLogin(held.key ?? "")).toMatchObject({
		accessToken: "a2",
		refreshToken: "r2",
	});
	expect(grok.state()).toEqual({ status: "ready" });
});

it("asks once however often the button is pressed", async () => {
	const { asked, grok } = setup(undefined, () =>
		json({ error: "authorization_pending" }, 400),
	);
	await Promise.all([grok.signIn(), grok.signIn()]);
	await grok.signIn();
	await vi.advanceTimersByTimeAsync(4_100);
	expect(asked).toHaveLength(1);
});

it("says why a sign-in did not finish: declined, or the code ran out", async () => {
	const declined = setup(undefined, () =>
		json({ error: "access_denied" }, 400),
	);
	await declined.grok.signIn();
	await vi.advanceTimersByTimeAsync(5_000);
	expect(declined.grok.state()).toMatchObject({ status: "failed" });
	const late = setup(undefined, () =>
		json({ error: "authorization_pending" }, 400),
	);
	await late.grok.signIn();
	await vi.advanceTimersByTimeAsync(6 * 60_000);
	expect(late.grok.state()).toMatchObject({
		status: "failed",
		message: expect.stringMatching(/expired/),
	});
});

it("a sign-in waiting for approval ends when a key is added instead", async () => {
	const { held, grok } = setup(undefined, rotated);
	await grok.signIn();
	grok.cancel();
	await vi.advanceTimersByTimeAsync(60_000);
	expect(held.key).toBeUndefined();
	expect(grok.state()).toEqual({ status: "ready" });
});

it("renews a sign-in that was not renewed for some days, and not before", async () => {
	const { held, asked, grok } = setup(login({ renewedAt: START }), rotated);
	vi.setSystemTime(START + 2 * DAY);
	await grok.keepAlive();
	expect(asked).toHaveLength(0);
	vi.setSystemTime(START + 3 * DAY + HOUR);
	await grok.keepAlive();
	expect(asked[0]?.get("refresh_token")).toBe("r1");
	expect(parseXaiLogin(held.key ?? "")).toMatchObject({
		refreshToken: "r2",
		renewedAt: START + 3 * DAY + HOUR,
	});
	expect(held.renewals).toBe(1);
	await grok.keepAlive();
	expect(asked).toHaveLength(1);
});

it("reads how old a sign-in saved by an earlier app is from when its token ended", async () => {
	const { asked, grok } = setup(login({ expiresAt: START - 4 * DAY }), rotated);
	await grok.keepAlive();
	expect(asked).toHaveLength(1);
});

it("never renews an API key, and does nothing without a sign-in", async () => {
	for (const key of ["xai-key", undefined]) {
		const { asked, grok } = setup(key, rotated);
		await grok.keepAlive();
		expect(asked).toHaveLength(0);
	}
});

it("keeps the sign-in through a lost connection or an xAI outage, and tries again", async () => {
	let answer: () => Response = () => {
		throw new TypeError("fetch failed");
	};
	const { held, asked, grok } = setup(
		login({ renewedAt: START - 5 * DAY }),
		() => answer(),
	);
	await grok.keepAlive();
	answer = () => json({}, 503);
	await grok.keepAlive();
	expect(parseXaiLogin(held.key ?? "")?.refreshToken).toBe("r1");
	expect(held.signedOut).toBe(false);
	answer = rotated;
	await grok.keepAlive();
	expect(asked).toHaveLength(3);
	expect(parseXaiLogin(held.key ?? "")?.refreshToken).toBe("r2");
});

it("is signed out only when xAI refuses the sign-in", async () => {
	const { held, grok } = setup(login({ renewedAt: START - 5 * DAY }), rejected);
	await grok.keepAlive();
	expect(held.key).toBeUndefined();
	expect(grok.state()).toEqual({ status: "signed-out" });
	expect(held.changes).toBeGreaterThan(0);
});

it("a chat and the background renew once between them", async () => {
	const { asked, grok } = setup(
		login({ renewedAt: START - 5 * DAY, expiresAt: START - 4 * DAY }),
		async () => {
			await new Promise((resolve) => setTimeout(resolve, 1000));
			return rotated();
		},
	);
	const all = Promise.all([
		grok.keepAlive(),
		grok.renew("r1"),
		grok.renew("r1"),
	]);
	await vi.advanceTimersByTimeAsync(1_000);
	const [, one, two] = await all;
	expect(asked).toHaveLength(1);
	expect(one.accessToken).toBe("a2");
	expect(two).toEqual(one);
	// A chat that still holds the token from before is given the current sign-in.
	expect((await grok.renew("r1")).accessToken).toBe("a2");
	expect(asked).toHaveLength(1);
	// The current one refused (a 401) is renewed.
	await Promise.all([grok.renew("r2"), vi.advanceTimersByTimeAsync(1_000)]);
	expect(asked).toHaveLength(2);
});

it("tells a chat its sign-in ended, and a chat after it", async () => {
	const { held, grok } = setup(login(), rejected);
	await expect(grok.renew("r1")).rejects.toBeInstanceOf(XaiLoginExpired);
	expect(held.signedOut).toBe(true);
	await expect(grok.renew("r1")).rejects.toBeInstanceOf(XaiLoginExpired);
});

it("leaves a login the person changed meanwhile alone", async () => {
	for (const [answer, key] of [
		[rotated, "xai-key"],
		[rejected, "xai-key"],
		[rotated, undefined],
	] as const) {
		const box = setup(login({ renewedAt: START - 5 * DAY }), () => {
			box.held.key = key;
			return answer();
		});
		await box.grok.keepAlive();
		expect(box.held.key).toBe(key);
		expect(box.held.signedOut).toBe(false);
	}
});

it("keeps a renewed sign-in that could not be saved, and saves it at the next look", async () => {
	const held = { key: login({ renewedAt: START - 5 * DAY }), broken: true };
	const fetcher = vi.fn<typeof fetch>(async () => rotated());
	const grok = createGrokSignIn({
		key: () => held.key,
		save: async (next) => {
			if (held.broken) throw new Error("keychain locked");
			held.key = next;
		},
		signedOut: () => false,
		endSignIn: async () => undefined,
		changed: () => undefined,
		renewed: () => undefined,
		signedIn: () => undefined,
		fetch: fetcher,
		random: () => 0,
	});
	expect((await grok.renew("r1")).refreshToken).toBe("r2");
	held.broken = false;
	await grok.keepAlive();
	expect(parseXaiLogin(held.key)?.refreshToken).toBe("r2");
	expect(fetcher).toHaveBeenCalledTimes(1);
});
