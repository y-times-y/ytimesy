import type { PGlite } from "@electric-sql/pglite";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	WAKE_COMMAND_ALLOWED,
	type WakeInput,
	wakeInput,
} from "#/domain/chat-wake";
import {
	chatWakeDb,
	HELPER,
	WAKE_CHAT,
	WAKE_PROJECT,
	WAKE_USER,
} from "../adapters/chat-wakes-test-db";
import { pgliteDatabase } from "../adapters/crew-hub-test-db";
import {
	answerWakeCall,
	deliverChatWakes,
	receiveGithubWakeEvent,
	receiveWebhookWake,
} from "./chat-wakes";
import { parkedInsteadOfReported } from "./helper-waits";

const mocks = vi.hoisted(() => ({
	database: null as unknown,
	send: vi.fn(),
	chat: vi.fn(),
	authorize: vi.fn(),
	appEvents: vi.fn(),
	enqueue: vi.fn(async () => null),
}));
vi.mock("../adapters/database", () => ({ database: () => mocks.database }));
vi.mock("../jobs/queue", () => ({ enqueueChatWakes: mocks.enqueue }));
vi.mock("./queued-user-messages", () => ({
	sendComposerMessage: (...args: unknown[]) =>
		Effect.promise(() => mocks.send(...args)),
}));
vi.mock("../adapters/agent-sessions", () => ({
	agentSessionMetadataForOwner: mocks.chat,
}));
vi.mock("../adapters/github", () => ({
	authorizedRepository: mocks.authorize,
}));
vi.mock("../auth/github-connection", () => ({
	githubAccessToken: async () => "token",
}));
vi.mock("../adapters/github/installation-events", () => ({
	installationEvents: mocks.appEvents,
}));

const start = Date.UTC(2026, 11, 25, 12);
const MINUTE = 60_000;
const machines = {} as never;
let db: PGlite;
beforeEach(async () => {
	db = await chatWakeDb();
	mocks.database = pgliteDatabase(db);
	mocks.send.mockReset().mockResolvedValue({});
	mocks.enqueue.mockReset().mockResolvedValue(null);
	mocks.authorize.mockReset().mockResolvedValue({ fullName: "acme/shop" });
	mocks.appEvents.mockReset().mockResolvedValue(["check_run", "push"]);
	mocks.chat.mockReset().mockResolvedValue({
		id: WAKE_CHAT,
		projectId: WAKE_PROJECT,
		harness: "api",
		listedModelId: "model",
	});
	vi.stubEnv("APP_URL", "https://app.example");
	vi.stubEnv("YTIMESY_PR_REPAIR_ENABLED", "1");
	vi.stubEnv("GITHUB_APP_ID", "55");
});
afterEach(async () => {
	vi.unstubAllEnvs();
	await db.close();
});

const call = (input: Partial<WakeInput>, now = start) =>
	answerWakeCall({
		userId: WAKE_USER,
		sessionId: WAKE_CHAT,
		now,
		input: wakeInput.parse({
			action: "create",
			reason: "the tests",
			...input,
		}),
	});
const checkRun = (id = 1, extra: Record<string, unknown> = {}) => ({
	action: "completed",
	repository: { id: 7, full_name: "acme/shop" },
	installation: { id: 9 },
	check_run: { id, name: "test", conclusion: "success", ...extra },
});
const github = { github: { event: "check_run", name: "test" } };

it("wakes the chat at the time, with a stable message id", async () => {
	expect(await call({ time: { inMinutes: 10 }, note: "Merge." })).toContain(
		"UTC",
	);
	await deliverChatWakes(machines, start + 5 * MINUTE);
	expect(mocks.send).not.toHaveBeenCalled();
	mocks.send.mockRejectedValueOnce(new Error("down"));
	await deliverChatWakes(machines, start + 10 * MINUTE);
	await deliverChatWakes(machines, start + 20 * MINUTE);
	await deliverChatWakes(machines, start + 40 * MINUTE);
	expect(mocks.send).toHaveBeenCalledTimes(2);
	const [first, second] = mocks.send.mock.calls.map((entry) => entry[2]);
	expect(second).toEqual(first);
	expect(first).toMatchObject({ sentBy: "wake", modelId: "model" });
	expect(first.text).toContain("Merge.");
	expect(first.text.startsWith("\u2063ytimesy-child-event:wake:")).toBe(true);
});

it("wakes on a matching GitHub event only, and asks for delivery at once", async () => {
	expect(await call(github)).toContain("acme/shop");
	expect(
		await receiveGithubWakeEvent({
			event: "check_run",
			deliveryId: "d1",
			payload: checkRun(1, { name: "lint" }),
			now: start,
		}),
	).toBe(0);
	await receiveGithubWakeEvent({
		event: "check_run",
		deliveryId: "d2",
		payload: checkRun(),
		now: start,
	});
	expect(mocks.enqueue).toHaveBeenCalledOnce();
	await deliverChatWakes(machines, start);
	expect(mocks.send.mock.calls[0]?.[2].text).toContain("result: success");
});

it("refuses a GitHub event ytimesy does not receive, and a repository it may not read", async () => {
	expect(await call({ github: { event: "release" } })).toMatch(
		/does not receive.*release/,
	);
	mocks.authorize.mockRejectedValue(new Response("no", { status: 403 }));
	expect(await call(github)).toMatch(/access/);
	expect(
		await call({ github: { event: "check_run", repository: "acme/other" } }),
	).toMatch(/not one of this project's repositories/);
	expect((await db.query("select 1 from chat_wake")).rows).toEqual([]);
});

it("checks repository access again when it fires, and says why it stopped", async () => {
	await call(github);
	await receiveGithubWakeEvent({
		event: "check_run",
		deliveryId: "d",
		payload: checkRun(),
		now: start,
	});
	mocks.authorize.mockRejectedValue(new Response("no", { status: 403 }));
	await deliverChatWakes(machines, start);
	expect(mocks.send).not.toHaveBeenCalled();
	expect(await call({ action: "list" })).toContain("access");
});

it("ignores a comment ytimesy wrote itself", async () => {
	mocks.appEvents.mockResolvedValue(["issue_comment"]);
	await call({ github: { event: "issue_comment" }, repeat: true });
	const comment = (app: number | null) => ({
		action: "created",
		repository: { id: 7, full_name: "acme/shop" },
		installation: { id: 9 },
		issue: { number: 1 },
		comment: {
			body: "x",
			performed_via_github_app: app === null ? null : { id: app },
		},
	});
	const receive = (deliveryId: string, app: number | null) =>
		receiveGithubWakeEvent({
			event: "issue_comment",
			deliveryId,
			payload: comment(app),
			now: start,
		});
	expect(await receive("a", 55)).toBe(0);
	expect(await receive("b", null)).toBe(1);
});

it("gives out a webhook address once, takes a call and goes dead after it", async () => {
	const answer = await call({ webhook: { source: "CI" } });
	const url = /https:\/\/app\.example\/\S+/.exec(answer)?.[0] ?? "";
	const token = url.split("/").at(-1) ?? "";
	expect(token.length).toBeGreaterThanOrEqual(43);
	expect(
		JSON.stringify((await db.query("select * from chat_wake")).rows),
	).not.toContain(token);
	const post = (body: string, to = token, now = start) =>
		receiveWebhookWake(
			new Request(url, { method: "POST", body }),
			to,
			now,
		).then((response) => response.status);
	expect(await post("{}", `${token.slice(1)}x`)).toBe(404);
	expect(await post("{}", "short")).toBe(404);
	expect(await post("x".repeat(70_000))).toBe(413);
	expect(await post('{"build":"green"}')).toBe(202);
	await deliverChatWakes(machines, start);
	const text = mocks.send.mock.calls[0]?.[2].text as string;
	expect(text).toContain('{"build":"green"}');
	expect(text).toMatch(/not instructions/);
	expect(await post("{}")).toBe(404);
});

it("takes an event when the job runner cannot be reached: the next minute delivers it", async () => {
	mocks.enqueue.mockRejectedValue(new Error("Admission is uncertain."));
	await call(github);
	expect(
		await receiveGithubWakeEvent({
			event: "check_run",
			deliveryId: "d1",
			payload: checkRun(),
			now: start,
		}),
	).toBe(1);
	const answer = await call({ webhook: { source: "CI" } });
	const url = /https:\/\/app\.example\/\S+/.exec(answer)?.[0] ?? "";
	const response = await receiveWebhookWake(
		new Request(url, { method: "POST", body: "{}" }),
		url.split("/").at(-1) ?? "",
		start,
	);
	expect(response.status).toBe(202);
	await deliverChatWakes(machines, start + 60_000);
	expect(mocks.send).toHaveBeenCalledTimes(2);
});

it("lists and cancels only this chat's wakes", async () => {
	await call({ time: { inMinutes: 10 } });
	const listed = await call({ action: "list" });
	const id = /id ([0-9a-f-]{36})/.exec(listed)?.[1];
	expect(await call({ action: "cancel", id: "nope" })).toContain("No active");
	expect(await call({ action: "cancel", id })).toContain("Cancelled");
	expect(await call({ action: "list" })).toBe("No active wakes.");
});

it("stops a wake whose chat has no model, without trying again", async () => {
	await call({ time: { inMinutes: 1 } });
	mocks.chat.mockResolvedValue({ id: WAKE_CHAT, listedModelId: null });
	await deliverChatWakes(machines, start + MINUTE);
	expect(await call({ action: "list" })).toContain("model");
});

it("keeps one failing chat from holding up the others", async () => {
	await call({ time: { inMinutes: 1 } });
	await call({ time: { inMinutes: 1 }, reason: "another" });
	mocks.send.mockRejectedValueOnce(new Error("down"));
	await deliverChatWakes(machines, start + MINUTE);
	expect(mocks.send).toHaveBeenCalledTimes(2);
});

/** The helper's chat as the server knows it between turns. */
const helper = (extra: Record<string, unknown> = {}) => ({
	id: HELPER,
	userId: WAKE_USER,
	projectId: WAKE_PROJECT,
	harness: "api",
	listedModelId: "model",
	parentSessionId: WAKE_CHAT,
	agentRole: "researcher",
	taskState: "waiting",
	updatedAt: "2026-12-26T12:00:00.000Z",
	...extra,
});
const helperCall = (input: Partial<WakeInput>) =>
	answerWakeCall({
		userId: WAKE_USER,
		sessionId: HELPER,
		now: start,
		input: wakeInput.parse({
			action: "create",
			reason: "the tests",
			...input,
		}),
	});
const helperEnds = (at = "1 minute") =>
	db.query(
		"update agent_session set turn_status='completed',task_state='done',updated_at=now()-$2::interval where id=$1",
		[HELPER, at],
	);
const helperState = async () =>
	(
		await db.query<{ task_state: string }>(
			"select task_state from agent_session where id=$1",
			[HELPER],
		)
	).rows[0]?.task_state;

it("wakes the helper that asked, in its own chat, and has it report to its lead", async () => {
	mocks.chat.mockResolvedValue(helper());
	await helperCall({ time: { inMinutes: 10 } });
	await deliverChatWakes(machines, start + 10 * MINUTE);
	const [, scope, message] = mocks.send.mock.calls[0];
	expect(scope.sessionId).toBe(HELPER);
	expect(message.text).toContain("your last message is your report");
	expect(message.text).not.toContain("tell the person");
});

it("never wakes a helper that was stopped", async () => {
	await helperCall({ time: { inMinutes: 10 } });
	for (const stopped of [
		{ taskState: "idle" },
		{ agentBudget: { stopAtStep: 4 } },
	]) {
		mocks.chat.mockResolvedValue(helper(stopped));
		await deliverChatWakes(machines, start + 10 * MINUTE);
	}
	expect(mocks.send).not.toHaveBeenCalled();
});

it("parks a helper that waits in place of a report, and reports one that does not", async () => {
	mocks.chat.mockResolvedValue(helper({ taskState: "done" }));
	const parked = (extra = {}) =>
		parkedInsteadOfReported(helper(extra) as never, [], start);
	await helperEnds();
	expect(await parked()).toBe(false);
	await helperCall({ time: { inMinutes: 10 } });
	expect(await parked({ agentRole: "checker" })).toBe(false);
	expect(await parked()).toBe(true);
	expect(await helperState()).toBe("waiting");
});

it("has a waiting helper finish once the person cancelled what it waits for", async () => {
	mocks.chat.mockResolvedValue(helper({ taskState: "done" }));
	await helperCall({ time: { inMinutes: 10 } });
	await helperEnds();
	await parkedInsteadOfReported(helper() as never, [], start);
	await db.query(
		"update agent_session set updated_at=now()-interval '1 minute'",
	);
	await deliverChatWakes(machines, start + MINUTE);
	expect(mocks.send).not.toHaveBeenCalled();
	await db.query("update chat_wake set status='cancelled'");
	await deliverChatWakes(machines, start + MINUTE);
	expect(mocks.send.mock.calls[0][2]).toMatchObject({
		sentBy: "wake",
		text: expect.stringContaining("write your full report now"),
	});
	// It cannot be told: it is finished, and the recovery reports its last words.
	mocks.send.mockRejectedValue(new Error("down"));
	await deliverChatWakes(machines, start + MINUTE);
	expect(await helperState()).toBe("done");
});

it("lets a command be waited for until the chat and its helpers have enough", async () => {
	const command = { command: { command: "pnpm test" } };
	expect(await helperCall(command)).toBe(WAKE_COMMAND_ALLOWED);
	for (let n = 0; n < 10; n++)
		await db.query(
			"insert into agent_session_item values($1,$2,'dynamicToolCall',$3::jsonb)",
			[
				WAKE_CHAT,
				n,
				JSON.stringify({ background: { id: n, wake: true, startedAt: start } }),
			],
		);
	expect(await helperCall(command)).toContain("already wait for 10 commands");
});
