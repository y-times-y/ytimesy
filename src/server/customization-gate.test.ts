import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
	user: null as { id: string; email: string } | null,
	calls: 0,
}));
vi.mock("#/server/auth/auth", () => ({
	requireUser: async () => {
		auth.calls++;
		if (!auth.user) throw new Response("Sign in required", { status: 401 });
		return auth.user;
	},
}));

const { customizationOnForRequest, requireCustomization } = await import(
	"./customization-gate"
);

const headers = new Headers();
const owner = { id: "owner-id", email: "owner@example.test" };

async function statusOf(run: Promise<unknown>) {
	try {
		await run;
		return 200;
	} catch (error) {
		return error instanceof Response ? error.status : 500;
	}
}

beforeEach(() => {
	auth.user = owner;
	auth.calls = 0;
});
afterEach(() => {
	vi.unstubAllEnvs();
});

describe("customization gate", () => {
	it("is off, with no session lookup, when the setting is unset (production)", async () => {
		vi.stubEnv("YTIMESY_CUSTOMIZATION_USERS", "");
		expect(await customizationOnForRequest(headers)).toBe(false);
		expect(await statusOf(requireCustomization(headers))).toBe(404);
		expect(auth.calls).toBe(0);
	});

	it("answers 404, not 401, to a signed-out caller while it is off for everyone", async () => {
		vi.stubEnv("YTIMESY_CUSTOMIZATION_USERS", "");
		auth.user = null;
		expect(await statusOf(requireCustomization(headers))).toBe(404);
	});

	it("is on for a listed person and answers 404 to anyone else", async () => {
		vi.stubEnv("YTIMESY_CUSTOMIZATION_USERS", "owner@example.test");
		expect(await customizationOnForRequest(headers)).toBe(true);
		expect(await requireCustomization(headers)).toEqual(owner);
		auth.user = { id: "someone", email: "someone@example.test" };
		expect(await customizationOnForRequest(headers)).toBe(false);
		expect(await statusOf(requireCustomization(headers))).toBe(404);
	});

	it("is off for a signed-out page when only some people have it", async () => {
		vi.stubEnv("YTIMESY_CUSTOMIZATION_USERS", "owner-id");
		auth.user = null;
		expect(await customizationOnForRequest(headers)).toBe(false);
	});

	it("is on for everyone with *, and the endpoints still need a session", async () => {
		vi.stubEnv("YTIMESY_CUSTOMIZATION_USERS", "*");
		auth.user = null;
		expect(await customizationOnForRequest(headers)).toBe(true);
		expect(await statusOf(requireCustomization(headers))).toBe(401);
	});
});
