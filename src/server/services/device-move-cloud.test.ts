import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { DeviceMoveRequest } from "../../domain/turn-box-protocol";
import { type DeviceMovePorts, deviceMove } from "./device-move-cloud";
import type { MachineVerdict } from "./moved-chat-machine";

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
		machine: { ok: true } as MachineVerdict,
		returned: { ok: true, projectId: "p1" } as Awaited<
			ReturnType<DeviceMovePorts["returnChat"]>
		>,
		page: {
			title: "In cloud",
			branch: "b",
			repository: "alice/app",
			running: false,
			rev: "7",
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
		machineWork: async () => {
			calls.push("machine");
			return world.machine;
		},
		clearMachine: async () => {
			calls.push("clear machine");
			return world.machine;
		},
		returnChat: async (input) => {
			calls.push(`return ${input.deviceId} ${input.rev}`);
			return world.returned;
		},
		notify: () => {
			calls.push("notify");
		},
		...over,
	};
	return { impl, calls, world };
}

const run = (p: DeviceMovePorts, request: DeviceMoveRequest) =>
	deviceMove(p, "alice", "mac-1", request);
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
			"clear machine",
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

	it("does not go up while the chat's old cloud machine holds work or could not be checked", async () => {
		for (const [found, says] of [
			[["2 changed files"], /2 changed files/],
			[[], /could not check/],
		] as const) {
			const { impl, calls, world } = ports();
			world.machine = { ok: false, found };
			const answer = await run(impl, commit);
			expect(answer).toMatchObject({ ok: false, code: "machine" });
			expect((answer as { message: string }).message).toMatch(says);
			expect(calls).not.toContain("commit");
			expect(calls).toContain("abort");
		}
	});

	it("does not go up when looking at the old machine fails outright", async () => {
		const { impl, calls } = ports({
			clearMachine: async () => {
				throw new Error("db down");
			},
		});
		expect(await run(impl, commit)).toMatchObject({ ok: false });
		expect(calls).not.toContain("commit");
		expect(calls).toContain("abort");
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

	it("every page says the history's revision, and only the first looks at the machine", async () => {
		const { impl, calls } = ports();
		for (const from of [0, 100])
			expect(await run(impl, { op: "read", chatId: chat, from })).toMatchObject(
				{ ok: true, rev: "7" },
			);
		expect(calls).toEqual(["read", "machine", "read"]);
	});

	it("work only the cloud machine has keeps the chat there: it says what and how to keep it", async () => {
		const { impl, world, calls } = ports();
		world.machine = {
			ok: false,
			found: ["2 changed files", "1 new file", "1 commit that was not pushed"],
		};
		for (const request of [
			{ op: "read", chatId: chat, from: 0 },
			{ op: "return", chatId: chat, rev: "7" },
		] as const) {
			const answer = await run(impl, request);
			expect(answer).toMatchObject({ ok: false, code: "machine" });
			expect((answer as { message: string }).message).toBe(
				"Its cloud machine has work that is nowhere else: 2 changed files, 1 new file and 1 commit that was not pushed. Ask the chat to commit and push it, then move it.",
			);
		}
		expect(calls.some((call) => call.startsWith("return"))).toBe(false);
	});

	it("a machine that cannot be checked keeps the chat there", async () => {
		const { impl, world } = ports();
		world.machine = { ok: false, found: [] };
		const answer = await run(impl, { op: "return", chatId: chat, rev: "7" });
		expect(answer).toMatchObject({ ok: false, code: "machine" });
		expect((answer as { message: string }).message).toMatch(
			/could not check .* Send it a message/,
		);
		const { impl: failing } = ports({
			machineWork: async () => {
				throw new Error("db down");
			},
		});
		await expect(
			run(failing, { op: "return", chatId: chat, rev: "7" }),
		).rejects.toThrow();
	});

	it("returns the chat to the computer that asked, at the revision it read, and tells the user's tabs", async () => {
		const { impl, calls } = ports();
		expect(await run(impl, { op: "return", chatId: chat, rev: "7" })).toEqual({
			ok: true,
		});
		expect(calls).toEqual(["machine", "return mac-1 7", "notify"]);
	});

	it("keeps the chat in the cloud when it changed, works, or is not the person's", async () => {
		for (const reason of ["changed", "running", "not-found"] as const) {
			const { impl, calls, world } = ports();
			world.returned = { ok: false, reason };
			expect(
				await run(impl, { op: "return", chatId: chat, rev: "7" }),
			).toMatchObject({ ok: false, code: reason });
			expect(calls).not.toContain("notify");
		}
	});

	it("no longer deletes a cloud chat for a computer: that lost what the computer does not copy", async () => {
		const { impl, calls } = ports();
		expect(await run(impl, { op: "delete", chatId: chat })).toMatchObject({
			ok: false,
			code: "refused",
		});
		expect(calls).toEqual([]);
	});
});
