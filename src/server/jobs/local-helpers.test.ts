import { describe, expect, it } from "vitest";
import type { AgentSessionRecord } from "../adapters/agent-sessions";
import { subagentTools } from "../services/subagent-tools";
import {
	LocalHelperHost,
	type LocalHelperRecord,
	type LocalHelperRoot,
	memoryHelperStorage,
	NOT_HELPER_OP,
} from "./local-helpers";
import { boxSubagentToolDeps } from "./turn-box-ports";

const root: LocalHelperRoot = {
	id: "lead-1",
	userId: "u1",
	projectId: "p1",
	title: "Lead",
	harness: "api" as never,
	listedModelId: "local/codex/gpt-test",
	folder: "/work/app",
};

type Started = { helper: LocalHelperRecord; text: string };

function setup() {
	const storage = memoryHelperStorage();
	const started: Started[] = [];
	const woken: string[] = [];
	const stopped: string[] = [];
	let n = 0;
	const host = new LocalHelperHost({
		storage,
		items: () => [],
		runTurn: (helper, text) => void started.push({ helper, text }),
		wakeLead: (_root, text) => void woken.push(text),
		stopTurn: (id) => void stopped.push(id),
		randomId: () => `id-${++n}`,
	});
	host.registerRoot(root);
	host.turnStarted(root.id);
	const callFor =
		(chatId: string) =>
		async <T>(op: string, args: unknown) => {
			const answer = await host.portsFor(chatId)(op, args, async () => null);
			if (answer === NOT_HELPER_OP) throw new Error(`not served: ${op}`);
			return answer as T;
		};
	const call = callFor(root.id);
	const treeOf = async () =>
		(await host.subagent(root.id, "tree", [
			"u1",
			root.id,
		])) as AgentSessionRecord[];
	const toolsFor = (
		parent: AgentSessionRecord,
		chatId: string,
		fork?: unknown,
	) =>
		subagentTools({
			machines: {} as never,
			parent,
			workspace: async () => ({
				machines: {} as never,
				vm: "computer:/work/app",
				cwd: "/work/app",
				branch: "ytimesy/local-lead-1",
				chatId,
			}),
			signal: new AbortController().signal,
			deps: {
				...boxSubagentToolDeps(callFor(chatId) as never),
				// The device's own: no role models, the lead's model.
				routes: async () => [],
				modelChoices: async () => [],
				fork: async () => {
					if (!fork) throw new Error("no fork in this test");
					return fork as never;
				},
			} as never,
		});
	const tools = async (fork?: unknown) =>
		toolsFor((await treeOf())[0] as AgentSessionRecord, root.id, fork);
	return {
		host,
		storage,
		started,
		woken,
		stopped,
		tools,
		toolsFor,
		treeOf,
		call,
	};
}

const exec = (tool: unknown, input: unknown) =>
	(
		tool as {
			execute: (input: unknown, options: unknown) => Promise<unknown>;
		}
	).execute(input, { toolCallId: "t", messages: [] });

describe("helpers in the app's own store", () => {
	it("starts a reader as a chat of its own with its brief, below the lead", async () => {
		const s = setup();
		const tools = await s.tools();
		const result = (await exec(tools.agent, {
			role: "researcher",
			title: "Count the entries",
			brief: "Count the entries in notes.txt",
		})) as { role: string; status: string };
		expect(result.role).toBe("researcher");
		expect(result.status).toContain("running");
		expect(s.started).toHaveLength(1);
		expect(s.started[0]?.text).toContain("Count the entries in notes.txt");
		const record = s.started[0]?.helper as LocalHelperRecord;
		expect(record).toMatchObject({
			parentId: "lead-1",
			rootId: "lead-1",
			access: "read_only",
			placement: "shared",
			listedModelId: "local/codex/gpt-test",
		});
		expect(s.storage.get(record.id)?.taskState).toBe("working");
		expect(s.storage.get(record.id)?.role).toBe("researcher");
	});

	it("gives a lead the report as a message when it is at rest", async () => {
		const s = setup();
		const tools = await s.tools();
		await exec(tools.agent, {
			role: "researcher",
			title: "Read",
			brief: "read it",
		});
		const helper = s.started[0]?.helper as LocalHelperRecord;
		// The lead's turn ended with the helper still running.
		s.host.turnEnded(root.id, { stopped: false });
		s.host.turnEnded(helper.id, {
			stopped: false,
			report: { summary: "Two entries.", eventType: "completed" },
		});
		expect(s.woken).toHaveLength(1);
		expect(s.woken[0]).toContain("Two entries.");
		expect(s.storage.get(helper.id)?.taskState).toBe("done");
	});

	it("hands a wait the report once, and does not deliver it again as a message", async () => {
		const s = setup();
		const tools = await s.tools();
		const waiting = exec(tools.agent, {
			role: "researcher",
			title: "Read",
			brief: "read it",
			wait: true,
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		const helper = s.started[0]?.helper as LocalHelperRecord;
		s.host.turnEnded(helper.id, {
			stopped: false,
			report: { summary: "Three entries.", eventType: "completed" },
		});
		const answer = (await waiting) as { report?: string };
		expect(answer.report).toBe("Three entries.");
		expect(s.woken).toEqual([]);
		s.host.turnEnded(root.id, { stopped: false });
		expect(s.woken).toEqual([]);
	}, 15_000);

	it("starts a writer with write access in a workspace of its own", async () => {
		const s = setup();
		const tools = await s.tools({
			vm: "computer:/work/.wt/writer",
			forkMs: 1,
			base: "abc",
			parentHead: "abc",
		});
		await exec(tools.agent, {
			role: "writer",
			title: "Make a file",
			brief: "make a.txt",
		});
		const record = s.started[0]?.helper as LocalHelperRecord;
		expect(record).toMatchObject({ role: "writer", access: "read_write" });
		const stored = s.storage.get(record.id);
		expect(stored?.vm).toBe("computer:/work/.wt/writer");
		expect(stored?.fork?.vmId).toBe("computer:/work/.wt/writer");
	});

	it("stops the helpers of a chat with it, and nothing they report wakes it", async () => {
		const s = setup();
		const tools = await s.tools();
		await exec(tools.agent, { role: "researcher", title: "A", brief: "a" });
		await exec(tools.agent, { role: "researcher", title: "B", brief: "b" });
		expect(s.started).toHaveLength(2);
		s.host.stopTree(root.id);
		expect([...s.stopped].sort()).toEqual(
			s.started.map((entry) => entry.helper.id).sort(),
		);
		for (const { helper } of s.started)
			s.host.turnEnded(helper.id, {
				stopped: true,
				report: { summary: "partial", eventType: "completed" },
			});
		s.host.turnEnded(root.id, { stopped: true });
		expect(s.woken).toEqual([]);
		for (const { helper } of s.started)
			expect(s.storage.get(helper.id)).toMatchObject({
				taskState: "idle",
				turnStatus: "idle",
			});
	});

	it("stops one helper from the agent panel and leaves its sibling and the lead running", async () => {
		const s = setup();
		const tools = await s.tools();
		await exec(tools.agent, { role: "researcher", title: "A", brief: "a" });
		await exec(tools.agent, { role: "researcher", title: "B", brief: "b" });
		const [first, second] = s.started;
		expect(s.host.stopHelper(first?.helper.id ?? "")).toBe(true);
		expect([...s.stopped]).toEqual([first?.helper.id]);
		expect(s.stopped).not.toContain(second?.helper.id);
		// A chat that is not a helper is not stopped here.
		expect(s.host.stopHelper(root.id)).toBe(false);
	});

	it("marks a helper a closed app left running as interrupted, and starts nothing", async () => {
		const s = setup();
		const tools = await s.tools();
		await exec(tools.agent, { role: "researcher", title: "A", brief: "a" });
		const id = (s.started[0] as Started).helper.id;
		const again = new LocalHelperHost({
			storage: s.storage,
			items: () => [],
			runTurn: () => {
				throw new Error("nothing restarts by itself");
			},
			wakeLead: () => {
				throw new Error("nothing wakes by itself");
			},
			stopTurn: () => undefined,
		});
		expect(again.markInterrupted()).toBe(1);
		expect(s.storage.get(id)).toMatchObject({
			interrupted: true,
			turnStatus: "idle",
			taskState: "idle",
		});
	});

	it("queues a message for a running helper's next step and starts its next turn with what waits", async () => {
		const s = setup();
		const tools = await s.tools();
		await exec(tools.agent, { role: "researcher", title: "A", brief: "a" });
		const helper = (s.started[0] as Started).helper;
		const result = (await exec(tools.agent_send, {
			id: "1",
			message: "also check b.txt",
		})) as { status: string };
		expect(result.status).toBe("message queued");
		const inbox = (await s.host.portsFor(helper.id)(
			"peerInboxRead",
			{},
			async () => null,
		)) as { message: string }[];
		expect(inbox.map((row) => row.message)).toEqual(["also check b.txt"]);
		// A turn that ends with a message still waiting starts the next one with it.
		s.host.turnEnded(helper.id, { stopped: false });
		expect(s.started).toHaveLength(2);
		expect(s.started[1]?.text).toBe("also check b.txt");
	});

	it("refuses a read-only helper that starts a writer", async () => {
		const s = setup();
		const tools = await s.tools();
		await exec(tools.agent, { role: "researcher", title: "A", brief: "a" });
		const first = (s.started[0] as Started).helper;
		const asHelper = s.toolsFor(
			(await s.treeOf()).find(
				(entry) => entry.id === first.id,
			) as AgentSessionRecord,
			first.id,
		);
		await expect(
			exec(asHelper.agent, { role: "writer", title: "Edit", brief: "edit it" }),
		).rejects.toThrow(/read-only/i);
	});

	it("refuses a helper past the nesting limit with the cloud's own message", async () => {
		const s = setup();
		let tools = await s.tools();
		let parentChat = root.id;
		let refusal = "";
		for (let level = 0; level < 6 && !refusal; level++) {
			try {
				await exec(tools.agent, {
					role: "researcher",
					title: `L${level}`,
					brief: "go deeper",
				});
			} catch (error) {
				refusal = (error as Error).message;
				break;
			}
			const child = s.started.at(-1)?.helper as LocalHelperRecord;
			parentChat = child.id;
			tools = s.toolsFor(
				(await s.treeOf()).find(
					(entry) => entry.id === child.id,
				) as AgentSessionRecord,
				parentChat,
			);
		}
		expect(refusal).not.toBe("");
	});
});

describe("the helper store's ports", () => {
	it("answers a helper chat's own facts: parent, role, workspace", async () => {
		const s = setup();
		const tools = await s.tools();
		await exec(tools.agent, { role: "researcher", title: "A", brief: "a" });
		const helper = (s.started[0] as Started).helper;
		const meta = (await s.host.portsFor(helper.id)(
			"sessionMetadata",
			{ sessionId: helper.id },
			async () => null,
		)) as AgentSessionRecord;
		expect(meta).toMatchObject({
			parentSessionId: "lead-1",
			agentRole: "researcher",
			taskPlacement: "shared",
		});
		const ancestors = (await s.host.portsFor(helper.id)(
			"sessionAncestors",
			{},
			async () => null,
		)) as AgentSessionRecord[];
		expect(ancestors.map((entry) => entry.id)).toEqual(["lead-1"]);
	});

	it("counts a helper's steps against its budget and lets a stop shorten it", async () => {
		const s = setup();
		const tools = await s.tools();
		await exec(tools.agent, { role: "researcher", title: "A", brief: "a" });
		const helper = (s.started[0] as Started).helper;
		const step = s.host.portsFor(helper.id);
		const first = (await step(
			"helperStep",
			{ op: "record" },
			async () => null,
		)) as {
			steps: number;
		};
		expect(first.steps).toBe(1);
		await exec(tools.agent_send, { id: "1", stop: true });
		const second = (await step(
			"helperStep",
			{ op: "record" },
			async () => null,
		)) as {
			steps: number;
			budget: { stopAtStep?: number };
		};
		expect(second.steps).toBe(2);
		expect(second.budget.stopAtStep).toBeGreaterThan(0);
	});

	it("leaves every other op to the session", async () => {
		const s = setup();
		const answer = await s.host.portsFor(root.id)(
			"devicePlacement",
			{},
			async () => ({ folder: "x" }),
		);
		expect(answer).toBe(NOT_HELPER_OP);
	});
});
