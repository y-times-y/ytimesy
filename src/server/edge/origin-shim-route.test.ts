import { describe, expect, it, vi } from "vitest";
import {
	ORIGIN_SHIM_PREFIX,
	signOriginShimCall,
} from "../../domain/origin-shim";
import { TurnBoxReplayGuard } from "../../domain/turn-box-grant";
import { type OriginShimHandlers, routeOriginShim } from "./origin-shim-route";

const SECRET = "s".repeat(40);
const NOW = 1_800_000_000_000;

function setup(configured: string | null | "default" = "default") {
	const secret =
		configured === "default" ? SECRET : (configured ?? undefined);
	const handlers = {
		"claude-runner-placement": vi.fn(async () => ({ runner: "r1" })),
		"note-box-turn": vi.fn(async () => true),
		admit: vi.fn(async () => undefined),
		"run-jobs": vi.fn(async () => undefined),
	};
	const replay = new TurnBoxReplayGuard();
	const call = async (
		method: string,
		body: unknown,
		options: {
			signWith?: string;
			signBody?: string;
			signAs?: string;
			at?: number;
			nonce?: string;
			verb?: string;
		} = {},
	) => {
		const text = JSON.stringify(body);
		const headers = await signOriginShimCall(
			options.signWith ?? SECRET,
			(options.signAs ?? method) as never,
			options.signBody ?? text,
			options.at ?? NOW,
			options.nonce,
		);
		return routeOriginShim(
			new Request(`https://edge.test${ORIGIN_SHIM_PREFIX}${method}`, {
				method: options.verb ?? "POST",
				headers,
				...(options.verb === "GET" ? {} : { body: text }),
			}),
			{
				secret,
				replay,
				handlers: handlers as unknown as OriginShimHandlers,
				now: () => NOW,
			},
		);
	};
	return { handlers, call };
}

const placement = {
	userId: "u1",
	sessionId: "s1",
	candidate: "runner-a",
};

describe("origin shim route", () => {
	it("is 404 until a 32 character secret is configured", async () => {
		expect((await setup(null).call("admit", {})).status).toBe(404);
		expect((await setup("short").call("admit", {})).status).toBe(404);
	});

	it("runs only the listed methods with the signed arguments", async () => {
		const { call, handlers } = setup();
		const response = await call("claude-runner-placement", placement);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ result: { runner: "r1" } });
		expect(handlers["claude-runner-placement"]).toHaveBeenCalledWith(placement);
		expect((await call("delete-everything", {})).status).toBe(404);
	});

	it("refuses a wrong secret, a tampered body and a signature for another method", async () => {
		const { call, handlers } = setup();
		expect(
			(await call("admit", {}, { signWith: "t".repeat(40) })).status,
		).toBe(401);
		expect(
			(
				await call("claude-runner-placement", placement, {
					signBody: JSON.stringify({ ...placement, candidate: "other" }),
				})
			).status,
		).toBe(401);
		expect(
			(await call("run-jobs", {}, { signAs: "admit" })).status,
		).toBe(401);
		expect(handlers.admit).not.toHaveBeenCalled();
		expect(handlers["run-jobs"]).not.toHaveBeenCalled();
	});

	it("refuses a stale or future timestamp", async () => {
		const { call } = setup();
		expect((await call("admit", {}, { at: NOW - 31_000 })).status).toBe(401);
		expect((await call("admit", {}, { at: NOW + 31_000 })).status).toBe(401);
		expect((await call("admit", {}, { at: NOW - 29_000 })).status).toBe(200);
	});

	it("accepts a nonce once", async () => {
		const { call } = setup();
		const nonce = "ab".repeat(16);
		expect((await call("admit", {}, { nonce })).status).toBe(200);
		expect((await call("admit", {}, { nonce })).status).toBe(401);
	});

	it("rejects a body that does not match the method, and any verb but POST", async () => {
		const { call, handlers } = setup();
		expect(
			(await call("claude-runner-placement", { userId: "u1" })).status,
		).toBe(400);
		expect(
			(await call("admit", { extra: 1 })).status,
		).toBe(400);
		expect((await call("admit", {}, { verb: "GET" })).status).toBe(405);
		expect(handlers["claude-runner-placement"]).not.toHaveBeenCalled();
	});

	it("answers 503 without detail when the Durable Object call fails", async () => {
		const { call, handlers } = setup();
		handlers.admit.mockRejectedValueOnce(new Error("secret detail"));
		const response = await call("admit", {});
		expect(response.status).toBe(503);
		expect(await response.text()).toBe("");
	});
});
