import { describe, expect, it } from "vitest";
import { permittedLoadModelOrigin } from "./load-model-origin";

const FAKE = "https://fake.example.workers.dev";

describe("the one extra model origin a load user's turn may reach", () => {
	it("allows exactly the configured origin, for a flagged load user only", () => {
		expect(
			permittedLoadModelOrigin("ytimesy-load-007", `${FAKE}/v1`, FAKE),
		).toBe(FAKE);
		// The setting may carry a path or a trailing slash; only the origin counts.
		expect(
			permittedLoadModelOrigin("ytimesy-load-007", `${FAKE}/v1`, `${FAKE}/v1/`),
		).toBe(FAKE);
	});

	it("never allows a real user, the test account, or an unset setting", () => {
		for (const userId of [
			"user-1",
			"ytimesy-test-account",
			"ytimesy-load-1",
			"ytimesy-load-0071",
			"x-ytimesy-load-007",
		])
			expect(
				permittedLoadModelOrigin(userId, `${FAKE}/v1`, FAKE),
				userId,
			).toBeUndefined();
		for (const setting of [undefined, "", "  "])
			expect(
				permittedLoadModelOrigin("ytimesy-load-007", `${FAKE}/v1`, setting),
			).toBeUndefined();
	});

	it("refuses another host, another port, plain http, credentials, and unparsable values", () => {
		for (const baseUrl of [
			"https://evil.example/v1",
			`${FAKE}.evil.example/v1`,
			"https://fake.example.workers.dev:8443/v1",
			"http://fake.example.workers.dev/v1",
			"https://user:pw@fake.example.workers.dev/v1",
			"not a url",
		])
			expect(
				permittedLoadModelOrigin("ytimesy-load-007", baseUrl, FAKE),
				baseUrl,
			).toBeUndefined();
		for (const setting of [
			"http://fake.example.workers.dev",
			"https://u:p@fake.example.workers.dev",
			"garbage",
		])
			expect(
				permittedLoadModelOrigin("ytimesy-load-007", `${FAKE}/v1`, setting),
				setting,
			).toBeUndefined();
	});
});
