import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { SessionItemId } from "#/domain/ids";
import { MID_TURN_USER_NOTE } from "#/domain/peer-inbox-injection";
import type { UserMessageItem } from "#/domain/session-item";
import { boxPortOps, TurnBoxPortForbidden } from "#/domain/turn-box-protocol";
import { FAKE_TURN, fakeEdge } from "../edge/turn-box-fake-edge";
import { TurnBoxEdgeClient, TurnBoxLeaseLost } from "./turn-box-client";
import { BOX_PORTS_UNAVAILABLE, boxTurnPorts } from "./turn-box-ports";
import { TurnPortUnavailable } from "./turn-ports";
import { localTurnPorts } from "./turn-ports-local";

const USER = "user-1";
const SESSION = FAKE_TURN.session_id;
const TURN = FAKE_TURN.id;

async function setup() {
	const edge = await fakeEdge();
	edge.queue.push({ ...edge.row });
	const requests: string[] = [];
	const client = new TurnBoxEdgeClient({
		edgeUrl: "https://edge.test",
		identity: edge.identity,
		fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
			requests.push(new URL(String(input)).pathname);
			return edge.fetchEdge(input, init);
		}) as typeof fetch,
		now: () => edge.state.now,
		socket: async () => {
			throw new Error("no socket in this test");
		},
	});
	const session = await client.claim();
	if (!session) throw new Error("no turn claimed");
	const ports = boxTurnPorts(session);
	/** What the edge saw for `op`: the args after validation. */
	const served = (op: string, result: unknown = null) => {
		const seen = vi.fn((_args: unknown) => undefined);
		(edge.state.ports as Record<string, unknown>)[op] = (args: unknown) => {
			seen(args);
			return result;
		};
		return seen;
	};
	return { edge, client, session, ports, requests, served };
}

describe("boxTurnPorts over the edge's port endpoint", () => {
	it("holds no room lease: every coordination action is answered locally and never reaches the edge (the chat's Durable Object is not on a box turn's path)", async () => {
		const { ports, requests } = await setup();
		const before = requests.length;
		for (const action of [
			"acquire",
			"renew",
			"resume",
			"takeover",
			"release",
		] as const)
			expect(
				await ports.coordinateConversationTurn(action, {
					userId: USER,
					sessionId: SESSION,
					turnId: TURN,
					leaseId: "l",
				}),
			).toBe(true);
		expect(requests.length).toBe(before);
	});

	it("serves each read and write through one lease-checked endpoint, never sending the user or turn", async () => {
		const { ports, served, requests } = await setup();
		const cases: [string, () => Promise<unknown>, unknown, unknown][] = [
			[
				"sessionMetadata",
				() => ports.agentSessionMetadataForOwner(USER, SESSION),
				{ sessionId: SESSION },
				{ id: SESSION },
			],
			[
				"sessionAncestors",
				() => ports.subagentAncestors(USER, SESSION),
				{},
				[],
			],
			[
				"importedSessions",
				() => ports.projectImportedSessions(USER, "p1"),
				{ projectId: "p1" },
				[],
			],
			[
				"projectYMode",
				() => ports.projectYMode(USER, "p1"),
				{ projectId: "p1" },
				null,
			],
			[
				"peerThread",
				() =>
					ports.peerThreadRead({
						userId: USER,
						projectId: "p1",
						selfId: SESSION,
						id: "t2",
					}),
				{ id: "t2" },
				"Thread text",
			],
			[
				"wakes",
				() =>
					ports.wakes({
						userId: USER,
						sessionId: SESSION,
						input: { action: "list" },
					}),
				{ input: { action: "list" } },
				"No active wakes.",
			],
			[
				"ownMachine",
				() =>
					ports.ownMachine({
						userId: USER,
						sessionId: SESSION,
						request: { size: "large", agent: "1" },
					}),
				{ request: { size: "large", agent: "1" } },
				{ changed: false, reason: "No." },
			],
			[
				"ownModel",
				() =>
					ports.ownModel({
						userId: USER,
						sessionId: SESSION,
						request: { model: "claude-code/opus", continue: true },
						running: { reasoning: "low" },
					}),
				{
					request: { model: "claude-code/opus", continue: true },
					running: { reasoning: "low" },
				},
				{ changed: false, error: "No." },
			],
			[
				"peerSend",
				() =>
					ports.peerThreadSend({
						userId: USER,
						projectId: "p1",
						selfId: SESSION,
						id: "t2",
						text: "hi",
						mode: "queue",
						exchangeId: "x1",
						hop: 1,
						turnId: "turn-1",
					}),
				{ id: "t2", text: "hi", mode: "queue", exchangeId: "x1", hop: 1 },
				"Sent",
			],
			[
				"modelConnection",
				() => ports.loadModelConnection(USER, "conn-1"),
				{ id: "conn-1" },
				{ id: "conn-1" },
			],
			[
				"lifecycleContinuations",
				() => ports.completedLifecycleContinuations(SESSION, TURN),
				{},
				2,
			],
			[
				"conversationPointCodeRef",
				() => ports.conversationPointCodeRef(USER, SESSION, "m1"),
				{ messageId: "m1" },
				"ref-1",
			],
			[
				"verificationBaseline",
				() => ports.readVerificationBaseline(USER, SESSION, "/work"),
				{ directory: "/work" },
				{ sha: "a" },
			],
			[
				"preparedCheckoutDirectory",
				() => ports.readPreparedCheckoutDirectory(USER, SESSION, null),
				{ projectId: null },
				"/work/x",
			],
			[
				"savePreparedCheckoutDirectory",
				() => ports.savePreparedCheckoutDirectory(USER, SESSION, "/work/x"),
				{ directory: "/work/x" },
				null,
			],
			[
				"projectDerivedValue",
				() => ports.readProjectDerivedValue(USER, "p1", "k"),
				{ projectId: "p1", key: "k" },
				{ v: 1 },
			],
			[
				"sessionDerivedValue",
				() => ports.readSessionDerivedValue(USER, SESSION, "k"),
				{ key: "k" },
				{ v: 2 },
			],
			[
				"saveSessionDerivedValue",
				() => ports.saveSessionDerivedValue(USER, SESSION, "k", { v: 3 }),
				{ key: "k", value: { v: 3 } },
				null,
			],
			[
				"pluginSkillIndex",
				() => ports.enabledPluginSkillIndex(USER, "p1"),
				{ projectId: "p1" },
				[],
			],
			[
				"pluginSkillBody",
				() => ports.pluginSkillBody(USER, "i1", "s1"),
				{ installId: "i1", skill: "s1" },
				{ body: "b" },
			],
			[
				"harnessVariant",
				() => ports.harnessVariantForUser(USER),
				{},
				{ lead: "x" },
			],
			["isDevEvalUser", () => ports.isDevEvalUser(USER), {}, false],
			[
				"replyRenderers",
				() => ports.replyRenderers?.(USER) ?? Promise.resolve(null),
				{},
				[{ via: "fence", name: "chart", hint: "JSON" }],
			],
			[
				"otherRunningTurnOnMachine",
				() => ports.otherRunningTurnOnMachine(USER, TURN, "vm-1"),
				{ vm: "vm-1" },
				true,
			],
			[
				"saveTaskResult",
				() =>
					ports.saveAgentTaskResultAndEvent({
						sessionId: SESSION,
						summary: "done",
						turnId: TURN,
						eventType: "completed",
					}),
				{ summary: "done", eventType: "completed" },
				"event-1",
			],
			[
				"enqueueTaskEvent",
				() => ports.enqueueAgentTaskEvent("e1"),
				{ eventId: "e1" },
				null,
			],
			[
				"archiveContext",
				() =>
					ports.archiveModelContext(USER, SESSION, [
						{ role: "user", content: "x" },
					]),
				{ messages: [{ role: "user", content: "x" }] },
				"context-1",
			],
			[
				"writeSecretsToVm",
				() =>
					ports.writeAgentProjectSecrets(
						{} as never,
						"vm" as never,
						{} as never,
					),
				{},
				null,
			],
			[
				"writeAttachmentsToVm",
				() =>
					ports.materializeMessageAttachments(
						{} as never,
						"vm" as never,
						USER,
						SESSION,
						[
							{
								id: "55555555-5555-4555-8555-555555555555",
								name: "shot.png",
								mediaType: "image/png",
								size: 4,
							},
						],
					),
				{
					attachments: [
						{
							id: "55555555-5555-4555-8555-555555555555",
							name: "shot.png",
							mediaType: "image/png",
							size: 4,
						},
					],
				},
				null,
			],
			[
				"ensureCodePoint",
				() =>
					ports.ensureConversationCodePoint(USER, SESSION, "m1", {
						cwd: "/work/x",
					} as never),
				{ messageId: "m1", cwd: "/work/x" },
				null,
			],
			["codexAuth", () => ports.hasManagedCodexAuth(USER), {}, true],
			[
				"subscriptionAccount",
				() =>
					(
						ports.subscriptionAccounts as NonNullable<
							typeof ports.subscriptionAccounts
						>
					).prepare("codex", {
						id: "turn-1",
						user_id: USER,
						session_id: SESSION,
					}),
				{ action: "prepare", provider: "codex" },
				null,
			],
			[
				"subscriptionAccount",
				() =>
					(
						ports.subscriptionAccounts as NonNullable<
							typeof ports.subscriptionAccounts
						>
					).rotate("claude", { user_id: USER }, 1_800_000_000_000),
				{
					action: "rotate",
					provider: "claude",
					reportedResetAt: 1_800_000_000_000,
				},
				{ kind: "none" },
			],
			[
				"commitTurn",
				() => ports.commitSessionTurn({} as never, []),
				{ items: [] },
				null,
			],
		];
		for (const [op, run, args, result] of cases) {
			const seen = served(op, result);
			const before = requests.length;
			const got = await run();
			expect(seen, op).toHaveBeenCalledWith(args);
			// One request per port call, to the one endpoint.
			expect(requests.slice(before), op).toEqual(["/box/v1/port"]);
			if (op === "conversationPointCodeRef") expect(got).toBe("ref-1");
			else if (result !== null) expect(got, op).toEqual(result);
		}
		// Every op the protocol lists has a box member and a case above (or is batched below).
		const covered = new Set(cases.map(([op]) => op));
		expect(
			boxPortOps.filter(
				(op) =>
					!covered.has(op) &&
					![
						// Asked with the turn's model settings: box-subscription-turn-e2e.test.ts.
						"codexSelection",
						"analytics",
						"userHubNote",
						"crewWaiting",
						"peerInboxRead",
						"peerInboxAccept",
						"projectSecretNames",
						// The edge does these itself at finalize (the box's ports are no-ops).
						"releaseHeldTaskEvents",
						"cloudProjectReport",
						// A device's workspace asks it (device-turn-e2e.test.ts), not the box's ports.
						"devicePlacement",
						"deviceAdopted",
						"deviceModels",
						// A device's own chat's secrets: device-turn-e2e.test.ts.
						"deviceProjectSecrets",
						"deviceSaveSecret",
						// The local git guard's push requests: device-turn-e2e.test.ts.
						"deviceRefusedPush",
						"deviceMarkPushRequested",
						// move_to_cloud's history, push and flip: device-move-to-cloud.test.ts.
						"deviceMoveState",
						"deviceMoveHistory",
						"deviceMoveCommit",
						// Restores the chat's own items after a failed move (owner and device checked like the other move ports).
						"deviceMoveAbort",
						// The signed-in user's own commit author for a device turn's checkout: device executor only.
						"deviceCommitAuthor",
						// Helper operations: turn-box-subagent-port.test.ts and box-turn-e2e.test.ts.
						"subagent",
						// MCP: turn-box-mcp-port.test.ts and box-turn-e2e.test.ts.
						"mcpListing",
						"mcpCall",
						// Memory: turn-box-memory-port.test.ts and box-turn-e2e.test.ts.
						"memory",
						// Tools the edge runs whole: turn-box-tool-port.test.ts and box-turn-e2e.test.ts.
						"remoteTool",
						"pushNotices",
						"commandReceipt",
						"canvasRevision",
						// Plain git on the VM: turn-box-machine-git-port.test.ts.
						"machineGit",
						// Y² and helpers: turn-box-y-squared-port.test.ts, turn-box-helper-port.test.ts, box-turn-e2e.test.ts.
						"ySquared",
						"helperStep",
						"helperMemory",
						// Failover: box-turn-e2e.test.ts ("model failover on a box").
						"planFailover",
						// Claude Code on a box: turn-box-claude-port.test.ts and box-claude-turn-e2e.test.ts.
						"claude",
					].includes(op),
			),
		).toEqual([]);
	});

	it("asks each read that is fixed for a turn once, and the post-settle work not at all", async () => {
		const { ports, session, requests, served } = await setup();
		served("sessionMetadata", { id: SESSION });
		served("projectYMode", { enabled: false });
		served("modelConnection", { id: "c1" });
		const before = requests.length;
		for (let step = 0; step < 5; step++) {
			await ports.agentSessionMetadataForOwner(USER, SESSION);
			await ports.projectYMode(USER, "p1");
			await ports.loadModelConnection(USER, "c1");
			await ports.modelAccess?.loadConnection(USER, "c1");
		}
		expect(requests.length - before).toBe(3);
		// Settled work is the edge's: no request from the box.
		const settled = requests.length;
		expect(await ports.releaseHeldAgentTaskEvents(SESSION)).toBe(0);
		expect(await ports.startQueuedUserTurn({} as never, USER, SESSION)).toBe(
			false,
		);
		expect(await ports.replaceSettledTurnItem({} as never, "i", null)).toBe(
			false,
		);
		await ports.recordCloudProjectReport({} as never, TURN, []);
		expect(requests.length).toBe(settled);
		expect(session.publishAfterFinalize).toBe(false);
	});

	it("a commit that left a push pending makes the box's finalize ask the edge to publish", async () => {
		const { ports, session, served } = await setup();
		served("commitTurn", { notice: "n", publish: true });
		const committed = await ports.commitSessionTurn({} as never, []);
		expect(committed?.notice).toBe("n");
		expect(session.publishAfterFinalize).toBe(true);
		// The push is the edge's: the box's publish does nothing and fails nothing.
		await expect(committed?.publish?.()).resolves.toEqual({});
	});

	it("hands an imported session's date over as a date, not the JSON's text", async () => {
		const { ports, served } = await setup();
		served("importedSessions", [
			{ id: "i1", sourceUpdatedAt: new Date("2026-12-30T00:00:00Z") },
		]);
		const [session] = await ports.projectImportedSessions(USER, "p1");
		expect(session?.sourceUpdatedAt.toISOString()).toBe(
			"2026-12-30T00:00:00.000Z",
		);
	});

	it("rejects a stale lease on every op, before any data is returned", async () => {
		const { edge, session } = await setup();
		for (const op of boxPortOps)
			(edge.state.ports as Record<string, unknown>)[op] = () => "SECRET-ROW";
		// Another box took the turn over: the grant's lease is no longer the row's.
		edge.row.lease_id = "99999999-9999-4999-8999-999999999999";
		const args: Record<string, unknown> = {
			sessionMetadata: { sessionId: SESSION },
			importedSessions: { projectId: "p" },
			projectYMode: { projectId: "p" },
			canvasRevision: { title: "t" },
			modelConnection: { id: "c" },
			conversationPointCodeRef: { messageId: "m" },
			verificationBaseline: { directory: "/" },
			preparedCheckoutDirectory: { projectId: null },
			projectDerivedValue: { projectId: "p", key: "k" },
			sessionDerivedValue: { key: "k" },
			pluginSkillIndex: { projectId: null },
			pluginSkillBody: { installId: "i", skill: "s" },
			otherRunningTurnOnMachine: { vm: "v" },
			savePreparedCheckoutDirectory: { directory: "/" },
			saveSessionDerivedValue: { key: "k", value: 1 },
			archiveContext: { messages: [] },
			cloudProjectReport: { items: [] },
			saveTaskResult: { summary: "s", eventType: "failed" },
			enqueueTaskEvent: {},
			analytics: {
				events: [
					{
						event: "turn_started",
						properties: {},
						identity: { key: "k", timestamp: 1 },
					},
				],
			},
			userHubNote: { topics: ["t"] },
			crewWaiting: { projectId: "p", ySquaredId: null, waitingOn: "question" },
			peerInboxAccept: { ids: ["a"] },
		};
		for (const op of boxPortOps)
			await expect(
				session.port(op, (args[op] ?? {}) as never),
				op,
			).rejects.toBeInstanceOf(TurnBoxLeaseLost);
		// None of the edge's handlers ran.
		expect(edge.calls.filter((call) => call.startsWith("port:"))).toEqual([]);
	});

	it("rejects a grant whose user is not the turn's user (wrong user)", async () => {
		const { edge, session, served } = await setup();
		const seen = served("sessionAncestors", ["row"]);
		// The row now belongs to someone else: the grant names user-1.
		edge.row.user_id = "someone-else";
		await expect(session.port("sessionAncestors", {})).rejects.toBeInstanceOf(
			TurnBoxLeaseLost,
		);
		expect(seen).not.toHaveBeenCalled();
	});

	it("refuses a call that names another user or chat on the box, without a request", async () => {
		const { ports, requests } = await setup();
		const before = requests.length;
		await expect(
			ports.agentSessionMetadataForOwner("victim", SESSION),
		).rejects.toBeInstanceOf(TurnBoxPortForbidden);
		await expect(
			ports.readSessionDerivedValue(
				USER,
				"33333333-3333-4333-8333-333333333333",
				"k",
			),
		).rejects.toBeInstanceOf(TurnBoxPortForbidden);
		await expect(
			ports.completedLifecycleContinuations(SESSION, "another-turn"),
		).rejects.toBeInstanceOf(TurnBoxPortForbidden);
		expect(requests.length).toBe(before);
	});

	it("answers an op with no edge handler as unavailable, and a bad argument as a failure", async () => {
		const { session, edge } = await setup();
		await expect(session.port("harnessVariant", {})).rejects.toBeInstanceOf(
			TurnPortUnavailable,
		);
		await expect(
			session.port("analytics", { events: [] } as never),
		).rejects.toThrow(/failed \(400\)/);
		// An op that is not in the protocol never reaches a handler.
		const response = await edge.fetchEdge("https://edge.test/box/v1/port", {
			method: "POST",
			headers: {
				authorization: `Bearer ${session.grant}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ op: "dropTable", args: {} }),
		});
		expect(response.status).toBe(400);
	});

	it("refuses a revoked box's port calls", async () => {
		const { edge, session, served } = await setup();
		const seen = served("harnessVariant", {});
		edge.state.revoked = true;
		await expect(session.port("harnessVariant", {})).rejects.toBeInstanceOf(
			TurnBoxPortForbidden,
		);
		expect(seen).not.toHaveBeenCalled();
	});

	it("keeps ports with no edge endpoint explicit: they throw, listed", async () => {
		const { ports, requests } = await setup();
		const before = requests.length;
		for (const name of BOX_PORTS_UNAVAILABLE) {
			if (name === "gitPushRequests") {
				expect(() => ports.gitPushRequests.latestRefused({} as never)).toThrow(
					TurnPortUnavailable,
				);
				continue;
			}
			expect(() => (ports[name] as () => unknown)(), name).toThrow(
				TurnPortUnavailable,
			);
		}
		expect(requests.length).toBe(before);
	});

	it("has the same members as the Durable Object's local ports", async () => {
		const { ports } = await setup();
		const members = (value: object) =>
			Object.keys(value)
				.filter(
					(key) =>
						key !== "modelAccess" &&
						key !== "flush" &&
						key !== "sentMessageWaiting" &&
						// The box's own: it keeps the socket open for a suggestion.
						key !== "holdForRequest",
				)
				.sort();
		expect(members(ports)).toEqual(members(localTurnPorts));
	});

	it("serves project secret NAMES only, never a value, env file or redaction list", async () => {
		const { ports, served } = await setup();
		const seen = served("projectSecretNames", {
			names: [{ name: "STRIPE_KEY", kind: "runtime" }],
			// A faulty edge that leaked values is not trusted either.
			envFile: "STRIPE_KEY=sk_live_abc",
			redact: ["sk_live_abc"],
		});
		const secrets = await ports.loadAgentProjectSecrets(USER, "p1");
		expect(seen).toHaveBeenCalledWith({});
		expect(secrets.names).toEqual([{ name: "STRIPE_KEY", kind: "runtime" }]);
		expect(secrets.redact).toEqual([]);
		expect(JSON.stringify(secrets)).not.toContain("sk_live");
	});

	it("batches analytics into one request, sent on flush", async () => {
		const { ports, served, requests } = await setup();
		const seen = served("analytics");
		const before = requests.length;
		for (let index = 0; index < 3; index++)
			await ports.captureServerAnalytics(
				USER,
				"harness_tool_completed",
				{} as never,
				{ key: `k${index}`, timestamp: new Date(5_000) },
			);
		expect(requests.length).toBe(before);
		await ports.flush();
		expect(requests.slice(before)).toEqual(["/box/v1/port"]);
		const [first] = seen.mock.calls;
		const events =
			(first?.[0] as { events: unknown[] } | undefined)?.events ?? [];
		expect(events).toHaveLength(3);
		expect(events[0]).toMatchObject({
			event: "harness_tool_completed",
			identity: { key: "k0", timestamp: 5_000 },
		});
	});

	it("sends the step's analytics before finalize, while the edge still takes them", async () => {
		const { ports, served, requests, edge } = await setup();
		const seen = served("analytics");
		await ports.captureServerAnalytics(
			USER,
			"harness_tool_completed",
			{} as never,
			{ key: "k", timestamp: new Date(5_000) },
		);
		const before = requests.length;
		await ports
			.finalizeApiTurn({} as never, "completed", [
				{ kind: "userMessage", id: edge.row.items_from, text: "request" },
			] as never)
			.catch(() => undefined);
		expect(seen).toHaveBeenCalledOnce();
		expect(requests.slice(before)[0]).toBe("/box/v1/port");
		expect(requests.slice(before)).toContain("/box/v1/finalize");
	});

	it("takes a message released in the app's own queue, though the inbox was just found empty, and only once", async () => {
		const { session, ports, served } = await setup();
		served("peerInboxRead", []);
		served("peerInboxAccept");
		const order: string[] = [];
		let released: { item: UserMessageItem; text: string }[] = [];
		session.queuedSends = {
			released: () => released,
			taken: (id) => {
				order.push(`taken ${id}`);
				released = [];
			},
			onRelease: () => () => undefined,
		};
		const inject = () =>
			ports.injectServerPeerMessages(SESSION, [], async (_all, users) => {
				order.push(`saved ${users.map((item) => item.id).join()}`);
			});
		expect(await inject()).toEqual([]);
		released = [
			{
				item: { kind: "userMessage", id: SessionItemId("m1"), text: "shorter" },
				text: "shorter",
			},
		];
		expect(await inject()).toEqual([
			{ role: "user", content: `${MID_TURN_USER_NOTE}\n\nshorter` },
		]);
		expect(order).toEqual(["saved m1", "taken m1"]);
		expect(await inject()).toEqual([]);
	});

	it("a renewal that says a sent message waits ends the wait after an empty inbox, once, with no request of its own", async () => {
		const { edge, session, ports, served, requests } = await setup();
		const read = served("peerInboxRead", []);
		served("peerInboxAccept");
		const inject = () =>
			ports.injectServerPeerMessages(SESSION, [], async () => undefined);
		await inject();
		await inject();
		expect(read, "asked again no sooner than 10 s").toHaveBeenCalledTimes(1);
		expect(ports.sentMessageWaiting?.()).toBe(false);

		edge.state.sentWaiting = true;
		const before = requests.length;
		await session.renew();
		expect(requests.slice(before)).toEqual(["/box/v1/renew"]);
		expect(ports.sentMessageWaiting?.()).toBe(true);
		const rows = [
			{
				id: "r1",
				message: "shorter",
				queued_send: {
					item: { kind: "userMessage", id: "m1", text: "shorter" },
					released: true,
				},
			},
		];
		const again = served("peerInboxRead", rows);
		expect(await inject()).toEqual([
			{ role: "user", content: `${MID_TURN_USER_NOTE}\n\nshorter` },
		]);
		expect(again).toHaveBeenCalledTimes(1);
		expect(ports.sentMessageWaiting?.(), "read").toBe(false);
	});

	it("a renewal that was on its way while the message was read does not bring it back", async () => {
		const { edge, session, ports, served } = await setup();
		served("peerInboxRead", []);
		edge.state.sentWaiting = true;
		const renewal = session.renew();
		session.inboxRead();
		await renewal;
		expect(ports.sentMessageWaiting?.()).toBe(false);
	});

	it("works with an edge that says nothing of sent messages (an older one), and an older box ignores the word", async () => {
		const { edge, session, ports } = await setup();
		delete (edge.ops as { sentMessageWaiting?: unknown }).sentMessageWaiting;
		edge.state.sentWaiting = true;
		expect(await session.renew()).toBe("renewed");
		expect(ports.sentMessageWaiting?.()).toBe(false);
		// What an older box parses with: the shapes before `sent`.
		const olderAck = z.object({
			t: z.literal("ack"),
			seq: z.number(),
			ok: z.boolean(),
			inbox: z.boolean().optional(),
		});
		expect(olderAck.parse({ t: "ack", seq: 1, ok: true, sent: true })).toEqual({
			t: "ack",
			seq: 1,
			ok: true,
		});
	});

	it("reads the inbox, saves the history, and only then accepts the rows", async () => {
		const { ports, served, edge } = await setup();
		const rows = [
			{ id: "r1", message: "hello from a peer", queued_send: null },
			{ id: "setup-catch-up:x", message: "ready", queued_send: null },
		];
		served("peerInboxRead", rows);
		const accepted = served("peerInboxAccept");
		const order: string[] = [];
		let catchUp = false;
		const history = [{ role: "user" as const, content: "first" }];
		const result = await ports.injectServerPeerMessages(
			SESSION,
			history,
			async (messages) => {
				order.push(`checkpoint:${messages.length}`);
				expect(accepted).not.toHaveBeenCalled();
			},
			() => false,
			() => {
				catchUp = true;
			},
		);
		expect(result).toEqual([
			...history,
			{ role: "user", content: "hello from a peer" },
		]);
		expect(order).toEqual(["checkpoint:2"]);
		expect(accepted).toHaveBeenCalledWith({ ids: ["r1"] });
		// The setup catch-up row is reported, never injected or accepted.
		expect(catchUp).toBe(true);
		expect(edge.calls.filter((call) => call.startsWith("port:"))).toEqual([
			"port:peerInboxRead",
			"port:peerInboxAccept",
		]);
		// An empty inbox is one read and no accept.
		served("peerInboxRead", []);
		await expect(
			ports.injectServerPeerMessages(SESSION, history, async () => undefined),
		).resolves.toBe(history);
	});

	it("points the model SDK at the edge proxy with a placeholder key and the grant-injecting fetch", async () => {
		const { ports, session } = await setup();
		expect(ports.modelAccess?.baseUrl).toBe("https://edge.test/box/v1/model");
		expect(ports.modelAccess?.apiKey).not.toBe(session.grant);
		expect(JSON.stringify(ports.modelAccess)).not.toContain(session.grant);
	});
});
