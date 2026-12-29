import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentSessionMachineSlug } from "#/domain/agent-session";
import { RecoveryRefused } from "#/domain/conversation-recovery-failure";
import { SessionItemId } from "#/domain/ids";
import {
	conversationForkState,
	forkCodeStart,
	ownsWritableCheckout,
	recoverConversation,
	retryConversationFork,
} from "../services/conversation-recovery";
import { WorkspaceProvisionError } from "../services/errors";
import type { WorkspaceMachines } from "../services/workspace-machines";
import { withAfterResponse } from "./after-response";
import { previousTurnMessages } from "./api-turns";
import {
	conversationPoint,
	conversationPointState,
	recordConversationPoint,
	recoveredConversation,
	saveRecoveredConversation,
} from "./conversation-recovery";
import { setThreadModel } from "./thread-model";
import { ensureTranscriptSchema } from "./transcript-test-schema";

const holder = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn() }));
vi.mock("./database", () => ({ database: () => holder }));
const code = vi.hoisted(() => ({
	capture: vi.fn(),
	restore: vi.fn(),
	present: vi.fn(),
	start: vi.fn(),
}));
vi.mock("../services/conversation-code-checkpoint", () => ({
	captureConversationCode: code.capture,
	restoreConversationCode: code.restore,
	assertConversationCodePresent: code.present,
	startCheckoutFromConversationCode: code.start,
}));
vi.mock("./project-machine-size", () => ({
	projectMachineSize: async () => undefined,
}));
const coordinate = vi.hoisted(() => vi.fn(async (_action: string) => true));
vi.mock("./conversation-turn-control", () => ({
	coordinateConversationTurn: coordinate,
}));
vi.mock("./agent-sessions", () => ({
	// Read without its transcript: callers must not see `items`.
	agentSessionMetadataForOwner: async (userId: string, id: string) => {
		const { items: _items, ...metadata } =
			(await sessionRow(userId, id)) ?? ({} as never);
		return _items === undefined ? null : metadata;
	},
	agentSessionItemsOfKindsForOwner: async (
		userId: string,
		ids: readonly string[],
		kinds: readonly string[],
	) => {
		const map = new Map<string, unknown[]>();
		for (const id of ids) {
			const row = await sessionRow(userId, id);
			if (!row) continue;
			map.set(
				id,
				(row.items as { kind: string }[]).filter((item) =>
					kinds.includes(item.kind),
				),
			);
		}
		return map;
	},
	agentSessionForOwner: (userId: string, id: string) => sessionRow(userId, id),
	projectBranchHeldByOtherSession: async () => false,
}));
async function sessionRow(userId: string, id: string) {
	{
		const row = (
			await holder.query(
				"select * from agent_session where id=$1 and user_id=$2",
				[id, userId],
			)
		).rows[0];
		return row
			? {
					id,
					userId,
					projectId: row.project_id,
					workspaceId: row.workspace_id,
					harness: row.harness,
					listedModelId: row.listed_model_id,
					title: row.title,
					turnStatus: row.turn_status,
					providerRef: row.provider_ref,
					parentSessionId: row.parent_session_id,
					agentRole: row.agent_role,
					baseBranch: row.base_branch,
					items: row.items,
					taskPlacement: null,
				}
			: null;
	}
}
let db: PGlite;
const session = randomUUID(),
	project = randomUUID();
beforeEach(async () => {
	// Forking is off unless enabled; these tests are about how a fork works.
	vi.stubEnv("YTIMESY_CONVERSATION_FORK_ENABLED", "1");
	coordinate.mockReset().mockResolvedValue(true);
	db = new PGlite();
	await db.exec(`create table agent_session(id uuid primary key,user_id text,project_id uuid,workspace_id uuid,harness text,title text,listed_model_id text,status text,turn_status text,task_access text,selected_branch text,working_branch text,base_branch text,task_branch text,agent_role text,parent_session_id uuid,provider_ref text,task_placement text,items jsonb default '[]',task_summary text,task_review_state text,updated_at timestamptz default now());
 create table agent_task_command_receipt(parent_session_id uuid references agent_session(id),request_id text,status text,response jsonb,created_at timestamptz default now(),completed_at timestamptz,updated_at timestamptz default now(),primary key(parent_session_id,request_id));
 create table api_turn(session_id uuid,user_id text,messages jsonb,model_id text,connection_revision text,executor text not null default 'node',created_at timestamptz default now());
 create table auth_user(id text primary key);
 insert into auth_user values ('alice');
 create role anon; create role authenticated;`);
	// Where a chat runs (execution_place, device_id), as the fork reads it.
	await db.exec(
		readFileSync(
			"supabase/migrations/20261121200000_local_devices.sql",
			"utf8",
		),
	);
	await db.query(
		"insert into agent_session(id,user_id,project_id,harness,title,turn_status,items)values($1,'alice',$2,'api','Original','idle','[]')",
		[session, project],
	);
	await ensureTranscriptSchema(db);
	holder.query.mockImplementation(async (sql: string, values: unknown[]) => {
		const result = await db.query(sql, values);
		return { ...result, rowCount: result.affectedRows || result.rows.length };
	});
	holder.connect.mockResolvedValue({ query: holder.query, release() {} });
	await recordConversationPoint(holder, {
		userId: "alice",
		sessionId: session,
		items: [
			{ kind: "userMessage", id: SessionItemId("first"), text: "Implement" },
		],
		messages: [{ role: "user", content: "Implement" }],
		modelId: "model",
		routeId: "route",
		revision: "revision",
	});
	await db.query("update agent_session set items=$2 where id=$1", [
		session,
		JSON.stringify([
			{ kind: "userMessage", id: "first", text: "Implement" },
			{ kind: "agentMessage", id: "answer", text: "Done" },
		]),
	]);
});
afterEach(() => {
	vi.unstubAllEnvs();
	return db.close();
});

it("reports whether a recovery point and its code exist without loading the point", async () => {
	expect(await conversationPointState("alice", session, "first")).toEqual({
		exists: true,
		hasCode: false,
	});
	expect(await conversationPointState("bob", session, "first")).toEqual({
		exists: false,
		hasCode: false,
	});
	expect(await conversationPointState("alice", session, "missing")).toEqual({
		exists: false,
		hasCode: false,
	});
	await db.query(
		"update agent_task_command_receipt set response=jsonb_set(response,'{result,code}',$1::jsonb)",
		[JSON.stringify({ ref: "refs/ytimesy/recovery/point-1" })],
	);
	expect(await conversationPointState("alice", session, "first")).toEqual({
		exists: true,
		hasCode: true,
	});
	await db.query(
		"update agent_task_command_receipt set response=jsonb_set(response,'{result,code}','null'::jsonb)",
	);
	expect(await conversationPointState("alice", session, "first")).toEqual({
		exists: true,
		hasCode: false,
	});
});

it("restores both public and actual history without resurrecting an incompatible model route", async () => {
	const point = await conversationPoint("alice", session, "first");
	if (!point) throw new Error("Missing point");
	expect(await conversationPoint("bob", session, "first")).toBeNull();
	await saveRecoveredConversation(holder, "alice", session, point);
	expect(
		(
			await db.query<{ items: unknown }>(
				"select items from agent_session where id=$1",
				[session],
			)
		).rows[0].items,
	).toEqual([]);
	// The caller decides how a different model reads it (provider-neutral).
	expect(await recoveredConversation("alice", session)).toEqual({
		messages: [],
		modelId: "model",
		revision: "revision",
	});
	expect(await recoveredConversation("bob", session)).toBeNull();
	await expect(
		recordConversationPoint(holder, {
			userId: "alice",
			sessionId: session,
			items: [
				{ kind: "userMessage", id: SessionItemId("first"), text: "Implement" },
				{ kind: "userMessage", id: SessionItemId("stale"), text: "Continue" },
			],
			messages: [{ role: "user", content: "Continue" }],
			modelId: "model",
			routeId: "route",
			revision: "revision",
		}),
	).rejects.toThrow("restored");
});

it("a restored chat whose model is changed next still leaves out what the restore undid", async () => {
	await db.exec(
		"alter table agent_session add column chat_role text; alter table api_turn add column if not exists id uuid default gen_random_uuid(), add column if not exists state text, add column if not exists failover jsonb; create table if not exists agent_peer_inbox(id text primary key,recipient_id uuid,message text,queued_send jsonb,accepted boolean not null default false);",
	);
	await db.exec(
		readFileSync(
			"supabase/migrations/20261124130000_thread_model_selection.sql",
			"utf8",
		),
	);
	await db.query(
		"insert into api_turn(session_id,user_id,messages,model_id,connection_revision,state) values($1,'alice',$2,'model','revision','completed')",
		[session, JSON.stringify([{ role: "user", content: "Implement" }])],
	);
	const next = () =>
		previousTurnMessages("alice", session, "model", "revision");
	expect(await next()).toEqual([{ role: "user", content: "Implement" }]);
	const point = await conversationPoint("alice", session, "first");
	if (!point) throw new Error("Missing point");
	await saveRecoveredConversation(holder, "alice", session, point);
	expect(await next()).toEqual([]);

	const change = await setThreadModel({
		userId: "alice",
		projectId: project,
		sessionId: session,
		modelId: "another-model",
		harness: "api",
		line: "Model changed by the Super agent",
		changeId: "c1",
	});
	expect(change.lineWritten).toBe(true);
	expect(await next()).toEqual([]);
});

it("does not read the saved model history of a restored point the transcript has moved past", async () => {
	const point = await conversationPoint("alice", session, "first");
	if (!point) throw new Error("Missing point");
	await saveRecoveredConversation(holder, "alice", session, point);
	await db.query("update agent_session set items=$2 where id=$1", [
		session,
		JSON.stringify([
			{ kind: "userMessage", id: "first", text: "Implement" },
			{ kind: "agentMessage", id: "later", text: "A new turn" },
		]),
	]);
	holder.query.mockClear();
	expect(await recoveredConversation("alice", session)).toBeNull();
	// The head holds a full copy of the history: one small read, not two.
	expect(holder.query).toHaveBeenCalledTimes(1);
});

it("forks into independent session ancestry and retains the original conversation", async () => {
	await db.query(
		"insert into api_turn(session_id,user_id,messages,model_id,connection_revision) values($1,'alice',$2::jsonb,'model-now',null)",
		[session, JSON.stringify([{ role: "user", content: "Continue" }])],
	);
	const recovered = await recoverConversation(
		{} as WorkspaceMachines,
		"alice",
		{
			projectId: project,
			sessionId: session,
			messageId: "first",
			mode: "fork",
		},
	);
	expect(recovered.id).not.toBe(session);
	expect(recovered.prompt).toBe("Implement");
	// The restored transcript comes back so the chat can show it at once.
	expect(recovered.items).toEqual([]);
	const fork = (
		await db.query<{
			items: unknown;
			parent_session_id: unknown;
			provider_ref: unknown;
		}>("select * from agent_session where id=$1", [recovered.id])
	).rows[0];
	expect(fork.items).toEqual([]);
	expect(fork.parent_session_id).toBeNull();
	expect(fork.provider_ref).toBeNull();
	expect(
		(
			await db.query<{ items: unknown[] }>(
				"select items from agent_session where id=$1",
				[session],
			)
		).rows[0].items,
	).toHaveLength(2);
	// The backup is copied by the database: the transcript and the latest
	// turn's messages, never read out and written back.
	const backup = (
		await db.query<{
			response: { ok: boolean; result: Record<string, unknown> };
		}>(
			"select response from agent_task_command_receipt where request_id like 'conversation-backup:%'",
		)
	).rows[0]?.response;
	expect(backup?.ok).toBe(true);
	expect(backup?.result.items).toHaveLength(2);
	expect(backup?.result).toMatchObject({
		messages: [{ role: "user", content: "Continue" }],
		modelId: "model-now",
	});
	expect(backup?.result).not.toHaveProperty("revision");
});

it("rejects other owners, running turns, active children, and code-less recovery", async () => {
	const input = {
		projectId: project,
		sessionId: session,
		messageId: "first",
		mode: "conversation" as const,
	};
	await expect(
		recoverConversation({} as WorkspaceMachines, "bob", input),
	).rejects.toThrow();
	await db.query("update agent_session set turn_status='running' where id=$1", [
		session,
	]);
	// A refusal the user can act on is typed, so its words reach the browser.
	await expect(
		recoverConversation({} as WorkspaceMachines, "alice", input),
	).rejects.toThrow(
		expect.objectContaining({
			name: "RecoveryRefused",
			message: expect.stringContaining("active turn"),
		}),
	);
	await db.query("update agent_session set turn_status='idle' where id=$1", [
		session,
	]);
	await expect(
		recoverConversation({} as WorkspaceMachines, "alice", {
			...input,
			mode: "code",
		}),
	).rejects.toThrow("checkpoint");
	await db.query(
		"insert into agent_session(id,user_id,parent_session_id,turn_status)values($1,'alice',$2,'running')",
		[randomUUID(), session],
	);
	await expect(
		recoverConversation({} as WorkspaceMachines, "alice", input),
	).rejects.toThrow("child tasks");
});

it("restores a builder-direct root chat's own checkout to its code point", async () => {
	const snapshot = (tree: string) => ({
		cwd: "/workspace/repo",
		tree: tree.repeat(40),
		indexTree: tree.repeat(40),
		head: "c".repeat(40),
		ref: `refs/ytimesy/recovery/${tree}`,
	});
	await db.query(
		"update agent_task_command_receipt set response=jsonb_set(response,'{result,code}',$2::jsonb) where parent_session_id=$1",
		[session, JSON.stringify(snapshot("a"))],
	);
	await db.query("update agent_session set provider_ref='vm-1' where id=$1", [
		session,
	]);
	code.capture.mockResolvedValue(snapshot("b"));
	code.restore.mockResolvedValue(undefined);
	const ensureRunning = vi.fn(async () => {});
	const recovered = await recoverConversation(
		{ ensureRunning } as unknown as WorkspaceMachines,
		"alice",
		{
			projectId: project,
			sessionId: session,
			messageId: "first",
			mode: "code",
		},
	);
	expect(recovered).toEqual({ id: session, prompt: null, items: null });
	expect(ensureRunning).toHaveBeenCalledWith("vm-1");
	expect(code.restore).toHaveBeenCalledWith(
		expect.objectContaining({ vm: "vm-1", cwd: "/workspace/repo" }),
		snapshot("a"),
		snapshot("b"),
	);
	// A root chat is not a reviewable task; code-only restore leaves review state alone.
	expect(
		(
			await db.query<{ task_review_state: unknown }>(
				"select task_review_state from agent_session where id=$1",
				[session],
			)
		).rows[0].task_review_state,
	).toBeNull();
});

it("holds the chat through a long code restore and frees it before committing", async () => {
	const snapshot = (tree: string) => ({
		cwd: "/workspace/repo",
		tree: tree.repeat(40),
		indexTree: tree.repeat(40),
		head: "c".repeat(40),
		ref: `refs/ytimesy/recovery/${tree}`,
	});
	await db.query(
		"update agent_task_command_receipt set response=jsonb_set(response,'{result,code}',$2::jsonb) where parent_session_id=$1",
		[session, JSON.stringify(snapshot("a"))],
	);
	await db.query("update agent_session set provider_ref='vm-1' where id=$1", [
		session,
	]);
	const steps: string[] = [];
	coordinate.mockImplementation(async (action) => {
		steps.push(action);
		return true;
	});
	const query = holder.query.getMockImplementation();
	holder.query.mockImplementation(async (sql: string, values: unknown[]) => {
		if (sql === "commit") steps.push("commit");
		return query?.(sql, values);
	});
	code.capture.mockResolvedValue(snapshot("b"));
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	try {
		code.restore.mockImplementation(async () => {
			// The restore outlives several coordination lease periods.
			vi.advanceTimersByTime(45_000);
		});
		await recoverConversation(
			{ ensureRunning: async () => {} } as unknown as WorkspaceMachines,
			"alice",
			{
				projectId: project,
				sessionId: session,
				messageId: "first",
				mode: "code",
			},
		);
	} finally {
		vi.useRealTimers();
	}
	expect(steps).toEqual([
		"acquire",
		"renew",
		"renew",
		"renew",
		"renew",
		"release",
		"commit",
	]);
});

it("rolls back a restore whose hold on the chat lapsed", async () => {
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	coordinate.mockImplementation(async (action) => action !== "renew");
	try {
		const sessionRow = await db.query<{ items: unknown }>(
			"select items from agent_session where id=$1",
			[session],
		);
		holder.connect.mockResolvedValue({
			query: async (sql: string, values: unknown[]) => {
				// The hold lapses while the current conversation is backed up.
				if (sql.startsWith("insert into agent_task_command_receipt"))
					vi.advanceTimersByTime(10_000);
				return holder.query(sql, values);
			},
			release() {},
		});
		await expect(
			recoverConversation({} as WorkspaceMachines, "alice", {
				projectId: project,
				sessionId: session,
				messageId: "first",
				mode: "conversation",
			}),
		).rejects.toThrow(/Lost hold of this chat/);
		expect(
			(
				await db.query<{ items: unknown }>(
					"select items from agent_session where id=$1",
					[session],
				)
			).rows[0].items,
		).toEqual(sessionRow.rows[0].items);
		expect(coordinate).toHaveBeenLastCalledWith("release", expect.anything());
	} finally {
		vi.useRealTimers();
	}
});

it("only rewinds checkouts a session owns", () => {
	expect(ownsWritableCheckout({ provider_ref: "vm" })).toBe(true);
	expect(ownsWritableCheckout({ provider_ref: null })).toBe(false);
	expect(
		ownsWritableCheckout({
			provider_ref: "vm",
			parent_session_id: "p",
			agent_role: "writer",
		}),
	).toBe(true);
	for (const agent_role of ["researcher", "reviewer", "checker", null] as const)
		expect(
			ownsWritableCheckout({
				provider_ref: "vm",
				parent_session_id: "p",
				agent_role,
			}),
		).toBe(false);
});

describe("forking at a message", () => {
	const snapshot = (tree: string) => ({
		cwd: "/workspace/repo",
		tree: tree.repeat(40),
		indexTree: tree.repeat(40),
		head: "c".repeat(40),
		ref: `refs/ytimesy/recovery/${tree}`,
	});
	const forkInput = {
		projectId: project,
		sessionId: session,
		messageId: "first",
		mode: "fork" as const,
	};
	const rows = async () =>
		(
			await db.query<Record<string, unknown>>(
				"select * from agent_session where user_id='alice' order by id=$1 desc",
				[session],
			)
		).rows;
	const machines = () => {
		const calls = {
			ensureRunning: vi.fn(async (vm: string) => vm),
			readTextFile: vi.fn(async () => "/workspace/repo\n"),
			forkWorkspace: vi.fn(async () => ({ vm: "vm-fork", forkMs: 5 })),
			exec: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
			destroy: vi.fn(async () => {}),
		};
		return { calls, machines: calls as unknown as WorkspaceMachines };
	};
	beforeEach(async () => {
		code.present.mockReset().mockResolvedValue(undefined);
		code.start.mockReset().mockResolvedValue(undefined);
		code.restore.mockReset();
		await db.query(
			"update agent_task_command_receipt set response=jsonb_set(response,'{result,code}',$2::jsonb) where parent_session_id=$1",
			[session, JSON.stringify(snapshot("a"))],
		);
		await db.query(
			"update agent_session set provider_ref='vm-1',selected_branch='ytimesy/original-111111',working_branch='ytimesy/original-111111',base_branch='main' where id=$1",
			[session],
		);
	});

	it("copies the source VM and starts the copy at the message's code on the fork's own branch", async () => {
		const { calls, machines: vms } = machines();
		const recovered = await recoverConversation(vms, "alice", forkInput);
		expect(recovered.prompt).toBe("Implement");
		expect(calls.ensureRunning).toHaveBeenCalledWith("vm-1");
		expect(code.present).toHaveBeenCalledWith(
			expect.objectContaining({ vm: "vm-1", cwd: "/workspace/repo" }),
			snapshot("a"),
		);
		expect(calls.forkWorkspace).toHaveBeenCalledWith(
			"vm-1",
			agentSessionMachineSlug(recovered.id),
			undefined,
		);
		const [source, fork] = await rows();
		const branch = fork.working_branch as string;
		expect(branch).toMatch(/^ytimesy\/original-[a-f0-9]{6}$/);
		expect(branch).not.toBe(source.working_branch);
		expect(code.start).toHaveBeenCalledWith(
			expect.objectContaining({ vm: "vm-fork", cwd: "/workspace/repo" }),
			snapshot("a"),
			branch,
		);
		expect(fork).toMatchObject({
			id: recovered.id,
			provider_ref: "vm-fork",
			status: "ready",
			selected_branch: branch,
			base_branch: "main",
			parent_session_id: null,
			items: [],
		});
		// The source keeps its VM, branch, transcript and code.
		expect(source).toMatchObject({
			provider_ref: "vm-1",
			working_branch: "ytimesy/original-111111",
		});
		expect(source.items).toHaveLength(2);
		expect(code.restore).not.toHaveBeenCalled();
		expect(calls.destroy).not.toHaveBeenCalled();
	});

	it("makes the fork's chat before its VM, so the VM's usage owner can be verified", async () => {
		const { calls, machines: vms } = machines();
		const owners: string[][] = [];
		calls.forkWorkspace.mockImplementation(async (...args: unknown[]) => {
			// Usage admission's owner lookup for an agent VM's slug.
			const found = await db.query<{ user_id: string }>(
				"select user_id from agent_session where 'ytimesy-ag-' || left(replace(id::text,'-',''),16)=$1",
				[args[1]],
			);
			owners.push(found.rows.map((row) => row.user_id));
			return { vm: "vm-fork", forkMs: 5 };
		});
		const recovered = await recoverConversation(vms, "alice", forkInput);
		expect(owners).toEqual([["alice"]]);
		expect((await rows())[1]).toMatchObject({
			id: recovered.id,
			provider_ref: "vm-fork",
			status: "ready",
			title: "Original (fork)",
		});
	});

	const forkState = (id: string) => conversationForkState("alice", project, id);

	it("opens the fork's chat with its transcript before its VM is copied", async () => {
		const { calls, machines: vms } = machines();
		let release = () => {};
		calls.forkWorkspace.mockImplementation(
			() =>
				new Promise((resolve) => {
					release = () => resolve({ vm: "vm-fork", forkMs: 5 });
				}),
		);
		const deferred: Promise<unknown>[] = [];
		const recovered = await withAfterResponse(
			(work) => deferred.push(work),
			() => recoverConversation(vms, "alice", forkInput),
		);
		// The response goes out now: the chat exists with its copied transcript
		// and no VM, and shows it is preparing.
		expect(recovered.prompt).toBe("Implement");
		expect(deferred).toHaveLength(1);
		expect((await rows())[1]).toMatchObject({
			id: recovered.id,
			provider_ref: null,
			status: "starting",
			title: "Original (fork)",
		});
		expect(await forkState(recovered.id)).toEqual({ state: "preparing" });
		await vi.waitFor(() => expect(calls.forkWorkspace).toHaveBeenCalled());
		release();
		await Promise.all(deferred);
		expect((await rows())[1]).toMatchObject({
			provider_ref: "vm-fork",
			status: "ready",
		});
		expect(await forkState(recovered.id)).toBeNull();
	});

	it("tries the VM copy once more when the provider refuses it once, and logs why", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const run = machines();
			run.calls.forkWorkspace.mockRejectedValueOnce(
				new WorkspaceProvisionError({
					operation: "create",
					message: "Workspace provisioning failed.",
					detail: "host recovering",
				}),
			);
			const recovered = await recoverConversation(
				run.machines,
				"alice",
				forkInput,
			);
			expect(run.calls.forkWorkspace).toHaveBeenCalledTimes(2);
			expect(await forkState(recovered.id)).toBeNull();
			expect(warn).toHaveBeenCalledWith(
				"Forking the machine failed once; trying again.",
				expect.objectContaining({
					operation: "create",
					detail: "host recovering",
				}),
			);
		} finally {
			warn.mockRestore();
		}
	});

	it("fails after the second refused copy and logs the provider's detail, not only its class", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const run = machines();
			const refusal = () =>
				new WorkspaceProvisionError({
					operation: "create",
					message: "Workspace provisioning failed.",
					detail: "no capacity on host",
				});
			run.calls.forkWorkspace
				.mockRejectedValueOnce(refusal())
				.mockRejectedValueOnce(refusal());
			const recovered = await recoverConversation(
				run.machines,
				"alice",
				forkInput,
			);
			expect(run.calls.forkWorkspace).toHaveBeenCalledTimes(2);
			expect(await forkState(recovered.id)).toEqual({
				state: "failed",
				message: "Couldn't fork this chat. Try again.",
			});
			expect(warn).toHaveBeenCalledWith(
				"Preparing a forked chat failed.",
				expect.objectContaining({
					error: "WorkspaceProvisionError",
					detail: "no capacity on host",
				}),
			);
		} finally {
			warn.mockRestore();
		}
	});

	it("keeps the fork's chat with a failure and a retry when its VM cannot be made", async () => {
		const first = machines();
		first.calls.forkWorkspace.mockRejectedValueOnce(new Error("no capacity"));
		const recovered = await recoverConversation(
			first.machines,
			"alice",
			forkInput,
		);
		expect((await rows())[1]).toMatchObject({
			id: recovered.id,
			provider_ref: null,
		});
		// Provider details stay on the server.
		expect(await forkState(recovered.id)).toEqual({
			state: "failed",
			message: "Couldn't fork this chat. Try again.",
		});
		const second = machines();
		expect(
			await retryConversationFork(
				second.machines,
				"alice",
				project,
				recovered.id,
			),
		).toBeNull();
		expect((await rows())[1]).toMatchObject({
			provider_ref: "vm-fork",
			status: "ready",
		});
		// Nothing left to retry once the VM is bound.
		expect(
			await retryConversationFork(
				second.machines,
				"alice",
				project,
				recovered.id,
			),
		).toBeNull();
		expect(second.calls.forkWorkspace).toHaveBeenCalledTimes(1);
	});

	it("removes a copy that could not start at the checkpoint; an undeletable one is removed by the retry", async () => {
		const first = machines();
		code.start.mockRejectedValueOnce(new Error("checkout failed"));
		first.calls.destroy.mockRejectedValueOnce(new Error("provider down"));
		const recovered = await recoverConversation(
			first.machines,
			"alice",
			forkInput,
		);
		expect(first.calls.destroy).toHaveBeenCalledWith("vm-fork");
		expect((await rows())[1]).toMatchObject({ provider_ref: null });
		expect((await forkState(recovered.id))?.state).toBe("failed");
		const second = machines();
		await retryConversationFork(
			second.machines,
			"alice",
			project,
			recovered.id,
		);
		expect(second.calls.destroy).toHaveBeenCalledWith("vm-fork");
		expect(second.calls.destroy.mock.invocationCallOrder[0]).toBeLessThan(
			second.calls.forkWorkspace.mock.invocationCallOrder[0],
		);
		expect(await forkState(recovered.id)).toBeNull();
	});

	it("fails the fork's copy without making a VM when the source no longer holds the checkpoint", async () => {
		const { calls, machines: vms } = machines();
		code.present.mockRejectedValue(
			new RecoveryRefused(
				"This message's code checkpoint is gone, so the chat was not forked.",
			),
		);
		const recovered = await recoverConversation(vms, "alice", forkInput);
		expect(calls.forkWorkspace).not.toHaveBeenCalled();
		expect(await forkState(recovered.id)).toEqual({
			state: "failed",
			message:
				"This message's code checkpoint is gone, so the chat was not forked.",
		});
	});

	it("refuses before making a chat or a VM while a child task runs", async () => {
		const { calls, machines: vms } = machines();
		await db.query(
			"insert into agent_session(id,user_id,parent_session_id,turn_status)values($1,'alice',$2,'running')",
			[randomUUID(), session],
		);
		await expect(recoverConversation(vms, "alice", forkInput)).rejects.toThrow(
			"child tasks",
		);
		expect(calls.forkWorkspace).not.toHaveBeenCalled();
		expect(
			(await rows()).filter((row) => row.title === "Original (fork)"),
		).toEqual([]);
	});

	describe("at a message whose turn never touched the workspace", () => {
		const point = (id: string, code?: object) =>
			db.query(
				`insert into agent_task_command_receipt(parent_session_id,request_id,status,response,created_at)
				 values($1,$2,'done',$3::jsonb,now()+$4::interval)`,
				[
					session,
					`conversation-point:${id}`,
					JSON.stringify({
						ok: true,
						result: {
							type: "conversation-point",
							userMessageId: id,
							prompt: id,
							items: [],
							messages: [],
							...(code ? { code } : {}),
						},
					}),
					`${id === "qa" ? 1 : 2} minutes`,
				],
			);
		beforeEach(async () => {
			// first (code turn) -> qa (no tools) -> later (code turn, maybe).
			await db.query("update agent_session set items=$2 where id=$1", [
				session,
				JSON.stringify(
					["first", "qa", "later"].map((id) => ({
						kind: "userMessage",
						id,
						text: id,
					})),
				),
			]);
			await point("qa");
			code.capture.mockReset().mockResolvedValue(snapshot("n"));
		});
		const qaFork = { ...forkInput, messageId: "qa" };

		it("forks from the next turn's code point: the Q&A turn changed nothing", async () => {
			await point("later", snapshot("b"));
			const { calls, machines: vms } = machines();
			await recoverConversation(vms, "alice", qaFork);
			expect(code.start).toHaveBeenCalledWith(
				expect.objectContaining({ vm: "vm-fork" }),
				snapshot("b"),
				expect.any(String),
			);
			expect(code.capture).not.toHaveBeenCalled();
			expect(calls.forkWorkspace).toHaveBeenCalledTimes(1);
		});

		it("forks from the checkout as it is now when no later turn touched the workspace", async () => {
			const { machines: vms } = machines();
			await recoverConversation(vms, "alice", qaFork);
			expect(code.capture).toHaveBeenCalledWith(
				expect.objectContaining({ vm: "vm-1", cwd: "/workspace/repo" }),
			);
			expect(code.start).toHaveBeenCalledWith(
				expect.anything(),
				snapshot("n"),
				expect.any(String),
			);
		});

		it("refuses when code was restored after the message, and when the later checkpoint is gone", async () => {
			await db.query(
				`insert into agent_task_command_receipt(parent_session_id,request_id,status,response,created_at)
				 values($1,'conversation-backup:x','done',$2::jsonb,now()+interval '90 seconds')`,
				[session, JSON.stringify({ result: { code: snapshot("r") } })],
			);
			await point("later", snapshot("b"));
			const first = machines();
			await expect(
				recoverConversation(first.machines, "alice", qaFork),
			).rejects.toThrow("Code was restored after this message");
			expect(first.calls.forkWorkspace).not.toHaveBeenCalled();
			await db.query(
				"delete from agent_task_command_receipt where request_id='conversation-backup:x'",
			);
			code.present.mockRejectedValue(new RecoveryRefused("checkpoint is gone"));
			const second = machines();
			const recovered = await recoverConversation(
				second.machines,
				"alice",
				qaFork,
			);
			expect(await forkState(recovered.id)).toEqual({
				state: "failed",
				message: "checkpoint is gone",
			});
			expect(second.calls.forkWorkspace).not.toHaveBeenCalled();
		});

		it("starts a fresh checkout only for a chat without its own", () => {
			expect(forkCodeStart({ ownsCheckout: false })).toBe("fresh");
			expect(forkCodeStart({ ownsCheckout: true })).toBe("checkpoint");
		});
	});

	it("gives a fork of a chat without a VM its own branch off the source's base, made at its first turn", async () => {
		await db.query("update agent_session set provider_ref=null where id=$1", [
			session,
		]);
		const { calls, machines: vms } = machines();
		const recovered = await recoverConversation(vms, "alice", forkInput);
		expect(calls.forkWorkspace).not.toHaveBeenCalled();
		const fork = (await rows())[1];
		expect(fork).toMatchObject({
			id: recovered.id,
			provider_ref: null,
			status: "starting",
			base_branch: "main",
		});
		expect(fork.working_branch).toMatch(/^ytimesy\/original-/);
		expect(fork.selected_branch).toBe(fork.working_branch);
	});
});
