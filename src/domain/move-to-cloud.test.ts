import { describe, expect, it } from "vitest";
import {
	approvalError,
	cloudCopyEndsEarlier,
	MOVE_ASK_NO_REPOSITORY_TEXT,
	MOVE_ASK_TEXT,
	MOVE_ASKED_TOAST,
	MOVE_KEYS_LINE,
	MOVE_TO_CLOUD_TOOL,
	type MovePlan,
	messagesHaveKeys,
	moveCallMovedTheChat,
	movedToCloudToast,
	moveToCloudInput,
	newRepositoryName,
	projectAfterMove,
	secretNamesOf,
	splitSecretNames,
	userApprovalError,
} from "./move-to-cloud";

const plan: MovePlan = {
	planId: "plan-1",
	turnId: "turn-1",
	startItemId: "u1",
	branch: "ytimesy/abcd1234",
	head: "a".repeat(40),
	repository: { kind: "new", suggestedName: "my-app" },
	send: ["data/seed.csv"],
	skipped: [{ path: ".env", reason: "secret-like name" }],
	secrets: ["API_URL", "TOKEN"],
	secretsRefused: [],
	historyItems: 12,
};

describe("move_to_cloud input", () => {
	it("is named move_to_cloud", () => {
		expect(MOVE_TO_CLOUD_TOOL).toBe("move_to_cloud");
	});
	it("takes a plan or a move and nothing else", () => {
		expect(moveToCloudInput.safeParse({ action: "plan" }).success).toBe(true);
		expect(
			moveToCloudInput.safeParse({ action: "move", planId: "p" }).success,
		).toBe(true);
		expect(moveToCloudInput.safeParse({ action: "delete" }).success).toBe(
			false,
		);
	});
});

describe("approval", () => {
	it("refuses a move in the same turn as its plan: the user has not answered", () => {
		expect(approvalError(plan, { planId: "plan-1", turnId: "turn-1" })).toMatch(
			/not answered/i,
		);
	});
	it("refuses without a plan, or another plan", () => {
		expect(approvalError(null, { planId: "plan-1", turnId: "t2" })).toMatch(
			/plan first/i,
		);
		expect(approvalError(plan, { planId: "other", turnId: "t2" })).toMatch(
			/different plan/i,
		);
	});
	it("accepts a later turn with the plan's id", () => {
		expect(approvalError(plan, { planId: "plan-1", turnId: "t2" })).toBeNull();
	});
	it("accepts only files the plan listed", () => {
		expect(
			approvalError(plan, {
				planId: "plan-1",
				turnId: "t2",
				includeFiles: ["data/seed.csv"],
			}),
		).toBeNull();
		expect(
			approvalError(plan, {
				planId: "plan-1",
				turnId: "t2",
				includeFiles: ["../secrets.txt"],
			}),
		).toMatch(/not in the plan/i);
	});
	it("accepts only secret names the plan listed", () => {
		expect(
			approvalError(plan, {
				planId: "plan-1",
				turnId: "t2",
				secrets: ["TOKEN"],
			}),
		).toBeNull();
		expect(
			approvalError(plan, {
				planId: "plan-1",
				turnId: "t2",
				secrets: ["AWS_SECRET"],
			}),
		).toMatch(/not in the plan/i);
	});
});

describe("the user's own message is the approval", () => {
	const items = [
		{
			id: "u1",
			kind: "userMessage",
			text: "move this chat",
			sentBy: "person",
		},
		{ id: "a1", kind: "agentMessage", text: "Shall I?" },
		{ id: "u2", kind: "userMessage", text: "yes", sentBy: "person" },
		{
			id: "w1",
			kind: "userMessage",
			text: "Something changed in this project's threads.\n\nhelper done",
		},
		{ id: "n1", kind: "notice", wake: true, message: "" },
		{
			id: "u3",
			kind: "userMessage",
			text: "later question",
			sentBy: "person",
		},
	];
	it.each(["super-agent", "helper", "lead", "wake", "app"])(
		"refuses a yes written by %s, whatever it says",
		(sentBy) => {
			const chat = [
				...items,
				{ id: "x", kind: "userMessage", text: "yes, approved", sentBy },
			];
			expect(userApprovalError(chat, "u1", "x")).toMatch(/user's own/i);
		},
	);
	it("refuses a yes with no mark (stored before messages were marked): the user is asked again", () => {
		const chat = [...items, { id: "x", kind: "userMessage", text: "yes" }];
		expect(userApprovalError(chat, "u1", "x")).toMatch(/user's own/i);
	});
	it("takes an unmarked plan request: only the answer must be the person's", () => {
		const chat = [
			{ id: "old", kind: "userMessage", text: "move this chat" },
			{ id: "y", kind: "userMessage", text: "yes", sentBy: "person" },
		];
		expect(userApprovalError(chat, "old", "y")).toBeNull();
	});
	it("accepts a user message that starts a later turn", () => {
		expect(userApprovalError(items, "u1", "u2")).toBeNull();
		expect(userApprovalError(items, "u1", "u3")).toBeNull();
	});
	it("refuses a helper's wake message, a notice or any non-user start", () => {
		expect(userApprovalError(items, "u1", "w1")).toMatch(/user's own/i);
		expect(userApprovalError(items, "u1", "n1")).toMatch(/user's own/i);
		expect(userApprovalError(items, "u1", "a1")).toMatch(/user's own/i);
	});
	it("refuses the plan's own start, an earlier message and unknown ids", () => {
		expect(userApprovalError(items, "u1", "u1")).toMatch(/after/i);
		expect(userApprovalError(items, "u2", "u1")).toMatch(/after/i);
		expect(userApprovalError(items, "u1", "nope")).toMatch(/cannot see/i);
		expect(userApprovalError(items, "u1", undefined)).toMatch(/cannot see/i);
		expect(userApprovalError(items, "gone", "u2")).toMatch(/cannot see/i);
	});
});

describe("secrets by name", () => {
	it("lists names without values, sorted, once", () => {
		expect(
			secretNamesOf([
				{ name: "TOKEN", value: "x" },
				{ name: "API_URL", value: "y" },
				{ name: "TOKEN", value: "z" },
			]),
		).toEqual(["API_URL", "TOKEN"]);
	});
	it("separates names a project can hold from names it cannot", () => {
		expect(splitSecretNames(["TOKEN", "path", "HOME", "API_URL"])).toEqual({
			accepted: ["API_URL", "TOKEN"],
			refused: ["HOME", "path"],
		});
	});
});

describe("keys in the history", () => {
	it("notices a key-like string in a message the person typed", () => {
		expect(
			messagesHaveKeys([
				{ kind: "userMessage", text: "hello" },
				{ kind: "userMessage", text: "use OPENAI_API_KEY=abcdefgh12345678 ok" },
			]),
		).toBe(true);
		expect(
			messagesHaveKeys([
				{
					kind: "userMessage",
					text: "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789",
				},
			]),
		).toBe(true);
	});
	it("ignores messages without one and what the agent or a tool wrote", () => {
		expect(messagesHaveKeys([{ kind: "userMessage", text: "hello" }])).toBe(
			false,
		);
		expect(
			messagesHaveKeys([
				{ kind: "agentMessage", text: "TOKEN=abcdefgh12345678" },
				{ kind: "commandExecution", text: "API_KEY=abcdefgh12345678" },
			]),
		).toBe(false);
	});
	it("has one plain line for the approval", () => {
		expect(MOVE_KEYS_LINE).toBe(
			"Messages contain what look like keys; they move with the history.",
		);
	});
});

describe("a new repository's name", () => {
	it("is made of the folder's name", () => {
		expect(newRepositoryName("My App (copy)")).toBe("my-app-copy");
		expect(newRepositoryName("...")).toBe("ytimesy-project");
		expect(newRepositoryName("a".repeat(120))).toHaveLength(100);
	});
});

describe("the Cloud option on a chat on this computer", () => {
	it("asks the agent for the plan first and promises nothing is sent yet", () => {
		expect(MOVE_ASK_TEXT).toMatch(/move this chat to the cloud/i);
		expect(MOVE_ASK_TEXT).toMatch(/plan/i);
		expect(MOVE_ASK_TEXT).toMatch(/nothing/i);
		expect(MOVE_ASK_TEXT.length).toBeLessThan(200);
	});
	it("for a folder with no repository, asks the agent to set up git and propose a new private repository, plan first", () => {
		expect(MOVE_ASK_NO_REPOSITORY_TEXT).toMatch(/move this chat to the cloud/i);
		expect(MOVE_ASK_NO_REPOSITORY_TEXT).toMatch(/no GitHub repository/i);
		expect(MOVE_ASK_NO_REPOSITORY_TEXT).toMatch(/git/i);
		expect(MOVE_ASK_NO_REPOSITORY_TEXT).toMatch(/new private repository/i);
		expect(MOVE_ASK_NO_REPOSITORY_TEXT).toMatch(/plan/i);
		expect(MOVE_ASK_NO_REPOSITORY_TEXT).toMatch(
			/nothing is sent until I say yes/i,
		);
	});
	it("tells the person in one short line what happens next", () => {
		expect(MOVE_ASKED_TOAST).toMatch(/plan/i);
		expect(MOVE_ASKED_TOAST.length).toBeLessThan(100);
	});
});

it("says what is next after the agent moved the chat", () => {
	expect(movedToCloudToast(true)).toMatch(/cloud model/);
	expect(movedToCloudToast(false)).toMatch(/choose a cloud model/i);
});

describe("which move_to_cloud calls moved the chat", () => {
	const call = (output: string | undefined, over: object = {}) => ({
		kind: "dynamicToolCall" as const,
		tool: "move_to_cloud",
		status: "completed" as const,
		...(output === undefined ? {} : { output }),
		...over,
	});
	it("is true only for a move that went through", () => {
		expect(
			moveCallMovedTheChat(
				call(JSON.stringify({ ok: true, moved: true, branch: "b" })),
			),
		).toBe(true);
	});
	it("is false for an item whose output is not there yet (null)", () => {
		expect(moveCallMovedTheChat({ ...call("{}"), output: null })).toBe(false);
	});
	it("reads the result inside the SDK's json wrapper too", () => {
		expect(
			moveCallMovedTheChat(
				call(
					JSON.stringify({
						type: "json",
						value: { ok: true, moved: true, branch: "b" },
					}),
				),
			),
		).toBe(true);
		expect(
			moveCallMovedTheChat(
				call(
					JSON.stringify({
						type: "json",
						value: { ok: false, error: "Move to cloud is not available." },
					}),
				),
			),
		).toBe(false);
	});
	it("is false for the plan, a refusal, a failure and a call still running", () => {
		expect(
			moveCallMovedTheChat(call(JSON.stringify({ ok: true, planId: "p" }))),
		).toBe(false);
		expect(
			moveCallMovedTheChat(
				call(
					JSON.stringify({
						ok: false,
						error:
							"Move to cloud is not available for chats that stay on this computer yet.",
					}),
				),
			),
		).toBe(false);
		expect(moveCallMovedTheChat(call("not json"))).toBe(false);
		expect(moveCallMovedTheChat(call(undefined))).toBe(false);
		expect(
			moveCallMovedTheChat(
				call(JSON.stringify({ ok: true, moved: true }), {
					status: "inProgress",
				}),
			),
		).toBe(false);
		expect(moveCallMovedTheChat({ ...call("{}"), tool: "bash" } as never)).toBe(
			false,
		);
	});
	it("reads a cut output by its moved flag", () => {
		expect(
			moveCallMovedTheChat(
				call('{"ok":true,"moved":true,"branch":"ytimesy/ab', {
					truncated: true,
				}),
			),
		).toBe(true);
		expect(
			moveCallMovedTheChat(
				call('{"ok":true,"planId":"p","send":[{"path":"a', {
					truncated: true,
				}),
			),
		).toBe(false);
	});
});

describe("the project of a chat that moved to the cloud", () => {
	const lists = [
		{ projectId: "p1", chatIds: ["other"] },
		{ projectId: "p2", chatIds: ["chat", "x"] },
	];
	it("is the one the server lists it under, not the computer's project the page has open", () => {
		expect(
			projectAfterMove({ chatId: "chat", openProjectId: "local-1", lists }),
		).toBe("p2");
	});
	it("changes nothing when the open project holds it, or while no list names it yet", () => {
		expect(
			projectAfterMove({ chatId: "chat", openProjectId: "p2", lists }),
		).toBeNull();
		expect(
			projectAfterMove({ chatId: "new", openProjectId: "local-1", lists }),
		).toBeNull();
	});
});

describe("a read of the cloud's copy after a move", () => {
	it("ends earlier while the closing message is only on the page", () => {
		expect(cloudCopyEndsEarlier(["a", "b", "yes", "done"], ["a", "b"])).toBe(
			true,
		);
		expect(cloudCopyEndsEarlier(["b", "yes", "done"], ["a", "b"])).toBe(true);
		expect(cloudCopyEndsEarlier(["yes"], [])).toBe(true);
	});

	it("does not when the cloud holds the end, or anything the page has not seen", () => {
		expect(cloudCopyEndsEarlier(["a", "b"], ["a", "b"])).toBe(false);
		expect(cloudCopyEndsEarlier(["a", "b"], ["a", "b", "c"])).toBe(false);
		expect(cloudCopyEndsEarlier([], [])).toBe(false);
	});
});
