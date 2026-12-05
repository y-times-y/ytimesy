import { expect, it, vi } from "vitest";
import { canaryTextOnlyTurn } from "./canary-text-only";

const owner = { id: "chat-1", userId: "ytimesy-load-001" };

it("is off unless YTIMESY_CANARY_TEXT_ONLY is on, and then reads nothing", async () => {
	const isCanary = vi.fn(async () => true);
	expect(await canaryTextOnlyTurn(owner, {}, isCanary)).toBe(false);
	expect(
		await canaryTextOnlyTurn(
			owner,
			{ YTIMESY_CANARY_TEXT_ONLY: "off" },
			isCanary,
		),
	).toBe(false);
	expect(isCanary).not.toHaveBeenCalled();
});

it("is on only for the canary's own chat", async () => {
	const env = { YTIMESY_CANARY_TEXT_ONLY: " On " };
	expect(await canaryTextOnlyTurn(owner, env, async () => true)).toBe(true);
	expect(await canaryTextOnlyTurn(owner, env, async () => false)).toBe(false);
});

it("keeps the machine when the chat cannot be read", async () => {
	expect(
		await canaryTextOnlyTurn(
			owner,
			{ YTIMESY_CANARY_TEXT_ONLY: "on" },
			async () => {
				throw new Error("down");
			},
		),
	).toBe(false);
});
