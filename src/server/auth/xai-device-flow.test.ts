import { expect, it, vi } from "vitest";
import { pollXaiDeviceCode, requestXaiDeviceCode } from "./xai-device-flow";

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status });
const answer = (body: unknown, status = 200) =>
	vi.fn<typeof fetch>(async () => json(body, status));
const code = {
	device_code: "device",
	user_code: "ABCD-1234",
	verification_uri: "https://accounts.x.ai/device",
	verification_uri_complete: "https://accounts.x.ai/device?code=ABCD-1234",
	expires_in: 600,
	interval: 5,
};

it("asks xAI for a code and where to approve it", async () => {
	const fetcher = answer(code);
	expect(await requestXaiDeviceCode(fetcher, 1000)).toEqual({
		deviceCode: "device",
		userCode: "ABCD-1234",
		verificationUrl: "https://accounts.x.ai/device?code=ABCD-1234",
		intervalMs: 5000,
		expiresAt: 601_000,
	});
	expect(String(fetcher.mock.calls[0]?.[0])).toBe(
		"https://auth.x.ai/oauth2/device/code",
	);
});

it("never shows a page that is not xAI's", async () => {
	for (const page of [
		"https://x.ai.example.com/device",
		"http://accounts.x.ai/device",
	])
		await expect(
			requestXaiDeviceCode(
				answer({ ...code, verification_uri_complete: page }),
				0,
			),
		).rejects.toThrow(/unexpected page/);
});

it("says so in plain words when xAI cannot be reached", async () => {
	await expect(
		requestXaiDeviceCode(async () => {
			throw new TypeError("fetch failed");
		}),
	).rejects.toThrow("Could not reach xAI; retry shortly.");
	await expect(requestXaiDeviceCode(answer({}, 500))).rejects.toThrow(
		"Could not start xAI sign-in; retry shortly.",
	);
});

it("waits while the code is not approved, slower when xAI asks, and through a lost connection", async () => {
	const poll = (fetcher: typeof fetch) => pollXaiDeviceCode("device", fetcher);
	expect(await poll(answer({ error: "authorization_pending" }, 400))).toEqual({
		status: "waiting",
	});
	expect(await poll(answer({ error: "slow_down" }, 400))).toEqual({
		status: "waiting",
		slowDown: true,
	});
	expect(
		await poll(async () => {
			throw new TypeError("fetch failed");
		}),
	).toEqual({ status: "waiting" });
});

it("ends with the tokens, or with why not", async () => {
	const tokens = { access_token: "a", refresh_token: "r", expires_in: 3600 };
	expect(await pollXaiDeviceCode("device", answer(tokens))).toEqual({
		status: "approved",
		tokens,
	});
	for (const [body, said] of [
		[{ error: "access_denied" }, /declined/],
		[{ error: "expired_token" }, /code expired/],
		[{ error: "other" }, /could not be completed/],
	] as const)
		expect(await pollXaiDeviceCode("device", answer(body, 400))).toMatchObject({
			status: "failed",
			message: expect.stringMatching(said),
		});
	expect(
		await pollXaiDeviceCode("device", answer({ access_token: "a" })),
	).toMatchObject({
		status: "failed",
		message: expect.stringMatching(/incomplete/),
	});
});
