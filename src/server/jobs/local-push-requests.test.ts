import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PUSH_CARD_LIFETIME_MS } from "#/domain/push-approval";
import {
	answerLocalPush,
	devicePushRequests,
	localPushCardState,
	readLocalPushRequest,
	recordLocalPushRequest,
} from "./local-push-requests";

const REQUEST = {
	id: "5b3c9a40-0b5e-4d3a-9a51-2f7d6f1e8c11",
	owner: "acme",
	name: "app",
	branch: "main",
	oldId: "a".repeat(40),
	newId: "b".repeat(40),
};

let gitDir: string;
beforeEach(() => {
	gitDir = fs.mkdtempSync(path.join(os.tmpdir(), "push-requests-"));
});
afterEach(() => fs.rmSync(gitDir, { recursive: true, force: true }));

describe("a push request kept on this computer", () => {
	it("is written beside the chat's git directory and read back", async () => {
		await recordLocalPushRequest(gitDir, REQUEST, 1000);
		expect(await readLocalPushRequest(gitDir, REQUEST.id)).toEqual({
			...REQUEST,
			requestedAt: 1000,
		});
		expect(await readLocalPushRequest(gitDir, "no-such-id")).toBeNull();
		expect(await readLocalPushRequest(gitDir, "../escape")).toBeNull();
	});

	it("shows pending until answered, and expired after a day", () => {
		const request = { ...REQUEST, requestedAt: 1000 };
		expect(localPushCardState(request, 2000)).toEqual({ answer: "pending" });
		expect(
			localPushCardState(request, 1000 + PUSH_CARD_LIFETIME_MS + 1),
		).toEqual({ answer: "expired", detail: "no answer within 24 hours" });
		expect(
			localPushCardState(
				{ ...request, answer: "pushed", detail: "bbbbbbb" },
				2000,
			),
		).toEqual({ answer: "pushed", detail: "bbbbbbb" });
	});
});

describe("answering a card on this computer", () => {
	const now = () => 5000;

	it("Approve pushes that exact commit once and keeps the answer", async () => {
		await recordLocalPushRequest(gitDir, REQUEST, 1000);
		const push = vi.fn(async () => ({ answer: "pushed" as const, detail: "" }));
		const state = await answerLocalPush({
			gitDir,
			id: REQUEST.id,
			action: "push",
			now,
			push,
		});
		expect(state).toEqual({ answer: "pushed", detail: "bbbbbbb" });
		expect(push).toHaveBeenCalledWith(
			expect.objectContaining({ branch: "main", newId: REQUEST.newId }),
		);
		// A second click (or a second window) never pushes again.
		const again = await answerLocalPush({
			gitDir,
			id: REQUEST.id,
			action: "push",
			now,
			push,
		});
		expect(again).toEqual(state);
		expect(push).toHaveBeenCalledTimes(1);
	});

	it("Deny pushes nothing and says cancelled", async () => {
		await recordLocalPushRequest(gitDir, REQUEST, 1000);
		const push = vi.fn();
		expect(
			await answerLocalPush({
				gitDir,
				id: REQUEST.id,
				action: "cancel",
				now,
				push,
			}),
		).toEqual({ answer: "cancelled", detail: "" });
		expect(push).not.toHaveBeenCalled();
		// A cancelled card cannot be pushed afterwards.
		expect(
			await answerLocalPush({
				gitDir,
				id: REQUEST.id,
				action: "push",
				now,
				push,
			}),
		).toEqual({ answer: "cancelled", detail: "" });
	});

	it("a push git refuses is failed with its reason, and a moved branch is outdated", async () => {
		await recordLocalPushRequest(gitDir, REQUEST, 1000);
		expect(
			await answerLocalPush({
				gitDir,
				id: REQUEST.id,
				action: "push",
				now,
				push: async () => ({ answer: "failed", detail: "remote rejected" }),
			}),
		).toEqual({ answer: "failed", detail: "remote rejected" });
		const other = { ...REQUEST, id: "6b3c9a40-0b5e-4d3a-9a51-2f7d6f1e8c11" };
		await recordLocalPushRequest(gitDir, other, 1000);
		expect(
			await answerLocalPush({
				gitDir,
				id: other.id,
				action: "push",
				now,
				push: async () => ({ answer: "outdated", detail: "" }),
			}),
		).toEqual({
			answer: "outdated",
			detail: "main has moved; ask the agent to rebase",
		});
	});

	it("a push that throws is failed, never lost", async () => {
		await recordLocalPushRequest(gitDir, REQUEST, 1000);
		const state = await answerLocalPush({
			gitDir,
			id: REQUEST.id,
			action: "push",
			now,
			push: async () => {
				throw new Error("The push was cancelled.");
			},
		});
		expect(state).toEqual({
			answer: "failed",
			detail: "The push was cancelled.",
		});
	});

	it("an expired card is settled expired and pushes nothing", async () => {
		await recordLocalPushRequest(gitDir, REQUEST, 1000);
		const push = vi.fn();
		const state = await answerLocalPush({
			gitDir,
			id: REQUEST.id,
			action: "push",
			now: () => 1000 + PUSH_CARD_LIFETIME_MS + 1,
			push,
		});
		expect(state.answer).toBe("expired");
		expect(push).not.toHaveBeenCalled();
	});

	it("an unknown card is said plainly", async () => {
		await expect(
			answerLocalPush({
				gitDir,
				id: REQUEST.id,
				action: "push",
				now,
				push: vi.fn(),
			}),
		).rejects.toThrow("This push card is no longer available.");
	});
});

describe("the request port of a turn on this computer", () => {
	const record = {
		owner: "acme",
		name: "app",
		branch: "main",
		oldId: "a".repeat(40),
		newId: "b".repeat(40),
	};

	function ports(taken: typeof record | null, answers: unknown) {
		const port = vi.fn(async (_op: string, _args: unknown) => answers);
		return {
			port,
			requests: devicePushRequests({
				port,
				take: async () => (taken ? { record: taken, gitDir } : null),
			}),
		};
	}

	it("asks the chat's own store for the refused push of that branch and keeps it beside the worktree", async () => {
		const { port, requests } = ports(record, { id: REQUEST.id, ...record });
		const row = await requests.latestRefused({
			userId: "u",
			projectId: "p",
			owner: "Acme",
			name: "App",
			branch: "main",
		});
		expect(row?.id).toBe(REQUEST.id);
		expect(port).toHaveBeenCalledWith("deviceRefusedPush", record);
		expect((await readLocalPushRequest(gitDir, REQUEST.id))?.newId).toBe(
			record.newId,
		);
	});

	it("finds nothing for another branch or repository", async () => {
		const { requests } = ports(record, { id: REQUEST.id, ...record });
		expect(
			await requests.latestRefused({
				userId: "u",
				projectId: "p",
				owner: "acme",
				name: "app",
				branch: "dev",
			}),
		).toBeNull();
		expect(
			await ports(null, null).requests.latestRefused({
				userId: "u",
				projectId: "p",
				owner: "acme",
				name: "app",
				branch: "main",
			}),
		).toBeNull();
	});
});
