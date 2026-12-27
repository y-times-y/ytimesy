import { describe, expect, it, vi } from "vitest";
import { isProjectYSquared } from "#/domain/project-y-mode";
import type { ThreadModel } from "#/domain/y-squared-models";
import { localOnlyPorts } from "./local-only-ports";
import type { LocalYSquaredSource } from "./local-y-squared";
import { TurnPortUnavailable } from "./turn-ports";

const y2: LocalYSquaredSource = {
	projectId: "local-0123456789abcdef",
	projectName: "shop-app",
	y2ChatId: "11111111-1111-4111-8111-111111111111",
	threads: () => [
		{
			id: "t1",
			title: "Fix the cart",
			state: "idle",
			createdAt: 1,
			updatedAt: 2,
			lastReply: "done",
		},
	],
	thread: (id) =>
		id === "t1"
			? {
					id: "t1",
					title: "Fix the cart",
					state: "idle",
					createdAt: 1,
					updatedAt: 2,
					lastReply: "done",
				}
			: null,
};

const ports = (over: { y2?: LocalYSquaredSource | null; chatId?: string }) =>
	localOnlyPorts({
		userId: "user-1",
		chatId: over.chatId ?? y2.y2ChatId,
		facts: () => ({
			folder: "/work/shop-app",
			projectId: "local-0123456789abcdef",
			title: "shop-app",
			y2: over.y2 === undefined ? y2 : over.y2,
		}),
	});

describe("the models a local-only chat's helpers can run on", () => {
	it("are this computer's own, read when asked", async () => {
		const facts = () => ({ folder: null, projectId: null, title: null });
		const models: ThreadModel[] = [];
		const port = localOnlyPorts({
			userId: "u",
			chatId: "c",
			facts,
			models: () => models,
		});
		expect(await port("deviceModels", {})).toEqual({ models: [] });
		models.push({ id: "local/codex/gpt-6-luna" } as ThreadModel);
		expect(await port("deviceModels", {})).toEqual({ models });
		expect(
			await localOnlyPorts({ userId: "u", chatId: "c", facts })(
				"deviceModels",
				{},
			),
		).toEqual({ models: [] });
	});

	it("carry the paid-key setting read now, on when the read fails", async () => {
		const read = vi
			.fn<() => Promise<boolean>>()
			.mockResolvedValueOnce(false)
			.mockRejectedValueOnce(new Error("offline"));
		const port = localOnlyPorts({
			userId: "u",
			chatId: "c",
			facts: () => ({ folder: null, projectId: null, title: null }),
			models: () => [],
			askBeforePaid: read,
		});
		expect(await port("deviceModels", {})).toEqual({
			models: [],
			askBeforePaid: false,
		});
		expect(await port("deviceModels", {})).toEqual({
			models: [],
			askBeforePaid: true,
		});
	});
});

describe("the ports of a local-only turn, for a Y2 and for any other chat", () => {
	it("tells the Y2's own turn it is its project's computer Y2", async () => {
		const mode = await ports({})("projectYMode", {
			projectId: "local-0123456789abcdef",
		});
		expect(isProjectYSquared(mode as never, y2.y2ChatId)).toBe(true);
	});

	it("tells any other chat nothing about a Y2 mode", async () => {
		expect(
			await ports({ y2: null, chatId: "t1" })("projectYMode", {
				projectId: "local-0123456789abcdef",
			}),
		).toBeNull();
	});

	it("answers the Y2's reads from the store, and refuses another chat the port", async () => {
		const rows = (await ports({})("ySquared", {
			dep: "list",
			args: ["user-1", "local-0123456789abcdef"],
		})) as { id: string }[];
		expect(rows.map((row) => row.id)).toEqual(["t1"]);
		await expect(
			ports({ y2: null, chatId: "t1" })("ySquared", {
				dep: "list",
				args: ["user-1", "local-0123456789abcdef"],
			}),
		).rejects.toBeInstanceOf(TurnPortUnavailable);
	});

	it("gives the Y2's own row its project and name", async () => {
		const row = (await ports({})("sessionMetadata", {})) as {
			id: string;
			projectId: string | null;
			title: string;
		};
		expect(row).toMatchObject({
			id: y2.y2ChatId,
			projectId: "local-0123456789abcdef",
			title: "shop-app",
		});
	});

	it("gives the Y2's own row its own route, so the threads it starts and retries have one", async () => {
		const row = (await ports({
			y2: { ...y2, ownModelId: () => "local/claude-code/claude-sonnet-5-5" },
		})("sessionMetadata", {})) as { listedModelId: string | null };
		expect(row.listedModelId).toBe("local/claude-code/claude-sonnet-5-5");
	});

	it("gives a refused push a card id on this computer, and accepts the card being posted", async () => {
		const port = ports({
			y2: null,
			chatId: "22222222-2222-4222-8222-222222222222",
		});
		const record = {
			owner: "acme",
			name: "app",
			branch: "main",
			oldId: "a".repeat(40),
			newId: "b".repeat(40),
		};
		const row = (await port("deviceRefusedPush", record)) as { id: string };
		expect(row).toEqual({
			...record,
			id: expect.stringMatching(/^[0-9a-f-]{36}$/),
		});
		const another = (await port("deviceRefusedPush", record)) as { id: string };
		expect(another.id).not.toBe(row.id);
		expect(await port("deviceMarkPushRequested", { requestId: row.id })).toBe(
			true,
		);
	});
});

describe("a local-only turn's reply-block renderers", () => {
	const facts = () => ({ folder: null, projectId: null, title: null });
	it("come from this computer's running mods, and are none without them", async () => {
		const renderers = [
			{ via: "fence" as const, name: "chart", hint: "JSON with labels" },
		];
		await expect(
			localOnlyPorts({
				userId: "u",
				chatId: "c",
				facts,
				replyRenderers: () => renderers,
			})("replyRenderers", {} as never),
		).resolves.toEqual(renderers);
		await expect(
			localOnlyPorts({ userId: "u", chatId: "c", facts })(
				"replyRenderers",
				{} as never,
			),
		).resolves.toEqual([]);
	});
});
