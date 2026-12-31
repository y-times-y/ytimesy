import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRAINING_POLICY_VERSION } from "../../../src/content/legal/versions";

const mocks = vi.hoisted(() => {
	(globalThis as Record<string, unknown>).__DEV__ = false;
	return { call: vi.fn(), openSheet: vi.fn(), stored: new Map<string, unknown>(), signedIn: (_now: { signedIn: boolean }, _before: { signedIn: boolean }) => {} };
});
vi.mock("@/lib/api", () => {
	class ApiError extends Error {
		constructor(readonly kind: string, message: string, readonly status?: number) {
			super(message);
		}
	}
	return { ApiError, call: mocks.call };
});
vi.mock("@/stores/app", () => ({ useApp: { subscribe: (heard: never) => (mocks.signedIn = heard) } }));
vi.mock("@/lib/open-sheet", () => ({ openSheet: mocks.openSheet }));
vi.mock("@/lib/storage", () => ({
	readStored: (key: string) => mocks.stored.get(key) ?? null,
	// As on a phone: written a moment later.
	writeStored: (key: string, value: unknown) => void setTimeout(() => mocks.stored.set(key, value), 5),
}));

const { ApiError } = await import("@/lib/api");
const { TRAINING_POLICY_SHOWN } = await import("@/lib/config");
const { mayReachAi, saveTrainingChoice, settlePermission, trainingChoiceStart } = await import("@/stores/ai-permission");

const server = (answered: boolean, strict: boolean) =>
	mocks.call.mockImplementation(async (name: string) => (name === "cloudConsent" ? { answered } : { strict }));

beforeEach(() => {
	settlePermission(false);
	mocks.signedIn({ signedIn: false }, { signedIn: true });
	mocks.stored.clear();
	mocks.call.mockReset();
	mocks.openSheet.mockReset().mockResolvedValue(undefined);
});

describe("the permission to send to an AI company", () => {
	it("is asked once, and remembered after a yes", async () => {
		const first = mayReachAi();
		const second = mayReachAi();
		settlePermission(true);
		expect(await Promise.all([first, second])).toEqual([true, true]);
		expect(await mayReachAi()).toBe(true);
		expect(mocks.openSheet).toHaveBeenCalledTimes(1);
	});

	it("is not asked again while the yes is still being written", async () => {
		const first = mayReachAi();
		settlePermission(true);
		await first;
		expect(await Promise.race([mayReachAi(), new Promise((r) => setTimeout(r, 1, "asked again"))])).toBe(true);
	});

	it("the next account on this phone is asked for itself", async () => {
		const first = mayReachAi();
		settlePermission(true);
		await first;
		mocks.signedIn({ signedIn: false }, { signedIn: true });
		void mayReachAi();
		expect(mocks.openSheet).toHaveBeenCalledTimes(2);
	});

	it("a closed sheet is a no, and the next message asks again", async () => {
		const first = mayReachAi();
		settlePermission(false);
		expect(await first).toBe(false);
		const second = mayReachAi();
		expect(mocks.openSheet).toHaveBeenCalledTimes(2);
		settlePermission(true);
		expect(await second).toBe(true);
	});

	it("a sheet that cannot open is a no", async () => {
		mocks.openSheet.mockRejectedValue(new Error("no screen"));
		expect(await mayReachAi()).toBe(false);
	});
});

describe("Help improve ytimesy", () => {
	it("starts on, and off in the EU, EEA, UK and Switzerland", async () => {
		server(false, false);
		expect(await trainingChoiceStart()).toBe(true);
		server(false, true);
		expect(await trainingChoiceStart()).toBe(false);
	});

	it("is not asked again, nor when it cannot be read", async () => {
		server(true, false);
		expect(await trainingChoiceStart()).toBeNull();
		mocks.call.mockRejectedValue(new Error("offline"));
		expect(await trainingChoiceStart()).toBeNull();
	});

	it("a newer policy holds up no message; any other failure is said", async () => {
		mocks.call.mockRejectedValue(new ApiError("server", "The policy changed", 409));
		await expect(saveTrainingChoice(true)).resolves.toBeUndefined();
		mocks.call.mockRejectedValue(new ApiError("offline", "No connection."));
		await expect(saveTrainingChoice(true)).rejects.toThrow("No connection.");
	});

	it("names the policy the app's words describe", () => {
		// When this fails, read the words in ai-permission.tsx and training-setting.tsx again.
		expect(TRAINING_POLICY_SHOWN).toBe(TRAINING_POLICY_VERSION);
	});
});
