import { describe, expect, it } from "vitest";
import type {
	DeviceMoveAnswer,
	DeviceMoveRequest,
} from "../../domain/turn-box-protocol";
import { localOnlyPorts } from "./local-only-ports";

/**
 * A local-only chat has no server record, so the move tool's server ports are
 * answered on the computer by this computer's own steps to the server
 * (docs/design/local-only-chats.md, 4.6): the history is staged, the commit
 * makes the cloud chat, and a failure drops the stage.
 */
const chat = "33333333-3333-4333-8333-333333333333";

function setup(answer: (request: DeviceMoveRequest) => DeviceMoveAnswer) {
	const sent: DeviceMoveRequest[] = [];
	const ports = localOnlyPorts({
		userId: "u1",
		chatId: chat,
		facts: () => ({
			folder: "/work/app",
			projectId: null,
			title: "Fix the redirect",
		}),
		move: async (request) => {
			sent.push(request);
			return answer(request);
		},
	});
	return { ports, sent };
}

describe("the move tool's ports on a local-only turn", () => {
	it("says the server holds nothing of the chat, and that a failed move must drop what it staged", async () => {
		const { ports, sent } = setup(() => ({ ok: true }));
		expect(await ports("deviceMoveState", {})).toEqual({
			ids: [],
			contentHome: "device",
		});
		expect(sent).toEqual([]);
	});

	it("stages the history under one move id, and commits with the count, the branch, the repository and the title", async () => {
		const { ports, sent } = setup((request) =>
			request.op === "stage"
				? { ok: true, staged: request.items.length }
				: { ok: true, projectId: "p1" },
		);
		await ports("deviceMoveHistory", {
			from: 0,
			items: [{ kind: "userMessage", id: "u1", text: "hi" }],
		});
		await ports("deviceMoveHistory", {
			from: 1,
			items: [
				{ kind: "agentMessage", id: "a1", text: "ok" },
				{ kind: "userMessage", id: "u2", text: "more" },
			],
		});
		await ports("deviceMoveCommit", {
			branch: "ytimesy/local-1",
			repository: "alice/app",
		});
		expect(sent.map((s) => s.op)).toEqual(["stage", "stage", "commit"]);
		const ids = new Set(sent.map((s) => (s as { moveId: string }).moveId));
		expect(ids.size).toBe(1);
		expect(sent[2]).toMatchObject({
			op: "commit",
			chatId: chat,
			count: 3,
			branch: "ytimesy/local-1",
			repository: "alice/app",
			title: "Fix the redirect",
		});
	});

	it("throws the server's own line when a step is refused, so the tool says why and nothing is claimed", async () => {
		const { ports } = setup(() => ({
			ok: false,
			code: "no-consent",
			message: "Choose whether ytimesy may keep this chat in the cloud first.",
		}));
		await expect(
			ports("deviceMoveHistory", {
				from: 0,
				items: [{ kind: "userMessage", id: "u1", text: "hi" }],
			}),
		).rejects.toThrow("Choose whether ytimesy may keep this chat");
	});

	it("aborts the current move, and the next attempt gets a new move id and counts from zero", async () => {
		const { ports, sent } = setup((request) =>
			request.op === "stage" ? { ok: true, staged: 1 } : { ok: true },
		);
		await ports("deviceMoveHistory", {
			from: 0,
			items: [{ kind: "userMessage", id: "u1", text: "hi" }],
		});
		await ports("deviceMoveAbort", {});
		await ports("deviceMoveHistory", {
			from: 0,
			items: [{ kind: "userMessage", id: "u1", text: "hi" }],
		});
		await ports("deviceMoveCommit", {
			branch: "b",
			repository: "alice/app",
		});
		const first = sent[0] as { moveId: string };
		const second = sent[2] as { moveId: string };
		expect(sent[1]).toEqual({ op: "abort", moveId: first.moveId });
		expect(second.moveId).not.toBe(first.moveId);
		expect(sent[3]).toMatchObject({ op: "commit", count: 1 });
	});

	it("needs a repository to land the chat in, and says so before asking the server", async () => {
		const { ports, sent } = setup(() => ({ ok: true }));
		await expect(ports("deviceMoveCommit", { branch: "b" })).rejects.toThrow(
			/repository/i,
		);
		expect(sent).toEqual([]);
	});

	it("sends a secret by name and value to the new chat's project, and never returns the value", async () => {
		const { ports, sent } = setup(() => ({ ok: true }));
		const answer = await ports("deviceSaveSecret", {
			scope: "project",
			name: "TOKEN",
			kind: "runtime",
			value: "s3cret-value",
		});
		expect(sent).toEqual([
			{
				op: "secret",
				chatId: chat,
				scope: "project",
				name: "TOKEN",
				kind: "runtime",
				value: "s3cret-value",
			},
		]);
		expect(JSON.stringify(answer ?? null)).not.toContain("s3cret-value");
	});

	it("has no move without a server step to make it: the ports stay as they were", async () => {
		const ports = localOnlyPorts({
			userId: "u1",
			chatId: chat,
			facts: () => ({ folder: null, projectId: null, title: null }),
		});
		await expect(
			ports("deviceMoveHistory", { from: 0, items: [] }),
		).rejects.toThrow();
	});
});
