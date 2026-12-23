import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { DeviceMoveRequest } from "../../domain/turn-box-protocol";
import { type DeviceMovePorts, deviceMove } from "./device-move-cloud";

/**
 * The server's steps of moving a local-only chat (docs/design/local-only-chats.md
 * 4.6) with fake ports: what each step asks of the database, what it refuses,
 * and that a failure leaves nothing.
 */
const chat = randomUUID();
const move = randomUUID();
const item = { kind: "userMessage", id: "u1", text: "hi" };

function ports(over: Partial<DeviceMovePorts> = {}) {
	const calls: string[] = [];
	const world = {
		consent: true,
		project: { projectId: "p1" } as { projectId: string } | null,
		workspace: { id: "w1" } as { id: string } | null,
		commit: { ok: true } as Awaited<ReturnType<DeviceMovePorts["commit"]>>,
		secrets: [] as unknown[],
		chatProject: "p1" as string | null,
		deleted: false,
		page: {
			title: "In cloud",
			branch: "b",
			repository: "alice/app",
			running: false,
			inCloud: true,
			total: 1,
			items: [{ position: 0, item }],
		} as Awaited<ReturnType<DeviceMovePorts["read"]>>,
	};
	const impl: DeviceMovePorts = {
		consent: async () => {
			calls.push("consent");
			return world.consent;
		},
		stage: async () => {
			calls.push("stage");
			return 1;
		},
		commit: async () => {
			calls.push("commit");
			return world.commit;
		},
		finish: async () => {
			calls.push("finish");
			return { ok: true as const, projectId: "p1" };
		},
		abort: async () => {
			calls.push("abort");
			return true;
		},
		projectForRepository: async () => {
			calls.push("project");
			return world.project;
		},
		workspaceForProject: async () => {
			calls.push("workspace");
			return world.workspace;
		},
		chatProject: async () => world.chatProject,
		saveSecret: async (input) => {
			calls.push("secret");
			world.secrets.push(input);
		},
		read: async () => {
			calls.push("read");
			return world.page;
		},
		deleteChat: async () => {
			calls.push("delete");
			return world.deleted;
		},
		notify: () => {
			calls.push("notify");
		},
		...over,
	};
	return { impl, calls, world };
}

const run = (p: DeviceMovePorts, request: DeviceMoveRequest) =>
	deviceMove(p, "alice", request);
const commit: DeviceMoveRequest = {
	op: "commit",
	moveId: move,
	chatId: chat,
	count: 1,
	branch: "ytimesy/local-1",
	repository: "alice/app",
	title: "Fix it",
};
const stage: DeviceMoveRequest = {
	op: "stage",
	moveId: move,
	chatId: chat,
	from: 0,
	items: [item],
};

describe("moving a local-only chat to the cloud", () => {
	it("stages history only after the account has answered the cloud question", async () => {
		const { impl, calls, world } = ports();
		world.consent = false;
		expect(await run(impl, stage)).toMatchObject({
			ok: false,
			code: "no-consent",
		});
		expect(calls).toEqual(["consent"]);
		world.consent = true;
		expect(await run(impl, stage)).toEqual({ ok: true, staged: 1 });
		expect(calls).toContain("stage");
	});

	it("commits: finds or makes the project, then makes the chat whole and tells the user's tabs", async () => {
		const { impl, calls } = ports();
		expect(await run(impl, commit)).toEqual({ ok: true, projectId: "p1" });
		expect(calls).toEqual([
			"consent",
			"project",
			"workspace",
			"commit",
			"notify",
		]);
	});

	it("refuses a commit with no project to land in, and stages nothing new or removes anything but the stage", async () => {
		const { impl, calls, world } = ports();
		world.project = null;
		expect(await run(impl, commit)).toMatchObject({
			ok: false,
			code: "no-project",
		});
		expect(calls).not.toContain("commit");
		// The staged history is dropped: a refused move leaves nothing behind.
		expect(calls).toContain("abort");
	});

	it("says why an incomplete upload or a taken chat id was refused, and drops the stage", async () => {
		for (const reason of [
			"incomplete",
			"chat-exists",
			"no-staged-history",
		] as const) {
			const { impl, calls, world } = ports();
			world.commit = { ok: false, reason };
			const answer = await run(impl, commit);
			expect(answer).toMatchObject({ ok: false });
			expect((answer as { code: string }).code).toBe(
				reason === "no-staged-history" ? "incomplete" : reason,
			);
			expect(calls).not.toContain("notify");
			expect(calls).toContain("abort");
		}
	});

	it("drops what a failing commit staged, and says the move did not happen", async () => {
		const { impl, calls } = ports({
			commit: async () => {
				throw new Error("db down");
			},
		});
		expect(await run(impl, commit)).toMatchObject({
			ok: false,
			code: "refused",
		});
		expect(calls).toContain("abort");
		expect(calls).not.toContain("notify");
	});

	it("aborts: deletes only the move's own stage", async () => {
		const { impl, calls } = ports();
		expect(await run(impl, { op: "abort", moveId: move })).toEqual({
			ok: true,
			aborted: true,
		});
		expect(calls).toEqual(["abort"]);
	});

	it("saves a secret to the chat's project by name and value, and refuses when the chat has none", async () => {
		const { impl, world } = ports();
		const secret: DeviceMoveRequest = {
			op: "secret",
			chatId: chat,
			scope: "project",
			name: "TOKEN",
			kind: "runtime",
			value: "s3cret-value",
		};
		expect(await run(impl, secret)).toEqual({ ok: true });
		expect(world.secrets).toEqual([
			{
				userId: "alice",
				projectId: "p1",
				scope: "project",
				name: "TOKEN",
				kind: "runtime",
				value: "s3cret-value",
			},
		]);
		world.chatProject = null;
		expect(await run(impl, secret)).toMatchObject({
			ok: false,
			code: "not-found",
		});
	});

	it("never echoes a secret's value back", async () => {
		const { impl } = ports();
		const answer = JSON.stringify(
			await run(impl, {
				op: "secret",
				chatId: chat,
				scope: "project",
				name: "TOKEN",
				kind: "runtime",
				value: "s3cret-value",
			}),
		);
		expect(answer).not.toContain("s3cret-value");
	});
});

describe("moving a cloud chat to this computer", () => {
	it("reads the cloud chat for its owner, and says not-found for anyone else's", async () => {
		const { impl, world } = ports();
		expect(
			await run(impl, { op: "read", chatId: chat, from: 0 }),
		).toMatchObject({ ok: true, title: "In cloud", total: 1 });
		world.page = null;
		expect(
			await run(impl, { op: "read", chatId: chat, from: 0 }),
		).toMatchObject({ ok: false, code: "not-found" });
	});

	it("will not hand a running chat to a computer", async () => {
		const { impl, world } = ports();
		world.page = { ...(world.page as object), running: true } as never;
		expect(
			await run(impl, { op: "read", chatId: chat, from: 0 }),
		).toMatchObject({ ok: false, code: "running" });
	});

	it("will not hand a chat whose latest work is not pushed to a computer: it says so plainly", async () => {
		const { impl, world } = ports();
		world.page = { ...(world.page as object), unpushed: true } as never;
		const answer = await run(impl, { op: "read", chatId: chat, from: 0 });
		expect(answer).toMatchObject({ ok: false, code: "not-pushed" });
		expect((answer as { message: string }).message).toMatch(
			/not pushed to GitHub/,
		);
	});

	it("deletes the cloud chat only when it can, and tells the user's tabs", async () => {
		const { impl, calls, world } = ports();
		expect(await run(impl, { op: "delete", chatId: chat })).toMatchObject({
			ok: false,
			code: "not-found",
		});
		expect(calls).not.toContain("notify");
		world.deleted = true;
		expect(await run(impl, { op: "delete", chatId: chat })).toEqual({
			ok: true,
		});
		expect(calls.at(-1)).toBe("notify");
	});
});
