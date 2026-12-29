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
	/** Helpers something is still going to wake. */
	const pending = new Set<string>();
	const ended: string[] = [];
	const stopped: string[] = [];
	let n = 0;
	let wakeAnswer: "started" | "queued" | "declined" = "started";
	const host = new LocalHelperHost({
		storage,
		items: () => [],
		runTurn: (helper, text) => void started.push({ helper, text }),
		wakeLead: (_root, text, ack) => {
			woken.push(text);
			ack(wakeAnswer);
		},
		stopTurn: (id) => void stopped.push(id),
		waits: {
			pending: (id) => pending.has(id),
			end: (ids) => {
				ended.push(...ids);
				for (const id of ids) pending.delete(id);
			},
		},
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
		answerWakes: (answer: "started" | "queued" | "declined") => {
			wakeAnswer = answer;
		},
		storage,
		started,
		woken,
		pending,
		ended,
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
	it("gives a lead that waits for new work the new report, not the one it already read", async () => {
		const s = setup();
		await exec((await s.tools()).agent, {
			role: "researcher",
			title: "Count",
			brief: "Count the entries",
		});
		const helper = s.started[0]?.helper.id as string;
		s.host.turnStarted(helper);
		s.host.turnEnded(helper, {
			stopped: false,
			report: { summary: "There are 2 entries.", eventType: "completed" },
		});
		// The lead reads the report as a message, at its next step.
		const inbox = await s.call<{ id: string }[]>("peerInboxRead", {});
		expect(inbox).toHaveLength(1);
		await s.call("peerInboxAccept", { ids: inbox.map((entry) => entry.id) });

		await s.host.subagent(root.id, "message", [root.id, helper, "Again"]);
		s.host.turnStarted(helper);
		expect(await s.host.subagent(root.id, "takeReport", [helper])).toBeNull();
		s.host.turnEnded(helper, {
			stopped: false,
			report: { summary: "There are 3 entries.", eventType: "completed" },
		});
		expect(await s.host.subagent(root.id, "takeReport", [helper])).toEqual({
			outcome: "completed",
			report: "There are 3 entries.",
		});
	});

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

	it("a message after a stop starts work that the old stop does not end", async () => {
		const s = setup();
		const tools = await s.tools();
		await exec(tools.agent, { role: "researcher", title: "A", brief: "a" });
		const helper = (s.started[0] as Started).helper;
		await exec(tools.agent_send, { id: "1", stop: true });
		expect(s.storage.get(helper.id)?.budget?.stopAtStep).toBeDefined();
		s.host.turnEnded(helper.id, {
			stopped: false,
			report: { summary: "Stopped early.", eventType: "completed" },
		});
		// The stop's own message was never read: it starts a turn, which may report.
		expect(s.started.at(-1)?.helper.budget?.stopAtStep).toBeUndefined();
		s.host.turnEnded(helper.id, {
			stopped: false,
			report: { summary: "Stopped.", eventType: "completed" },
		});
		const before = s.started.length;
		await exec(tools.agent_send, { id: "1", message: "One more thing" });
		expect(s.started.length).toBeGreaterThan(before);
		expect(s.started.at(-1)?.helper.budget?.stopAtStep).toBeUndefined();
		expect(s.storage.get(helper.id)?.budget?.stopAtStep).toBeUndefined();
		expect(s.storage.get(helper.id)?.budget?.steps).toBe(helper.budget?.steps);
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

	async function twoRunning(s: ReturnType<typeof setup>) {
		const tools = await s.tools();
		await exec(tools.agent, { role: "researcher", title: "A", brief: "a" });
		await exec(tools.agent, { role: "researcher", title: "B", brief: "b" });
		return s.started.map((entry) => entry.helper);
	}
	const finish = (
		s: ReturnType<typeof setup>,
		helper: LocalHelperRecord,
		summary: string,
	) =>
		s.host.turnEnded(helper.id, {
			stopped: false,
			report: { summary, eventType: "completed" },
		});

	it("delivers both reports of two helpers that end together while the lead is idle", async () => {
		const s = setup();
		const [a, b] = await twoRunning(s);
		s.host.turnEnded(root.id, { stopped: false });
		finish(s, a as LocalHelperRecord, "ALPHA-OK");
		finish(s, b as LocalHelperRecord, "BETA-OK");
		// The first report woke the lead; the second waits for that turn's end.
		expect(s.woken).toHaveLength(1);
		s.host.turnStarted(root.id);
		s.host.turnEnded(root.id, { stopped: false });
		expect(s.woken.join("\n")).toContain("ALPHA-OK");
		expect(s.woken.join("\n")).toContain("BETA-OK");
	});

	it("delivers both reports when the lead is mid-turn, once, at its turn's end", async () => {
		const s = setup();
		const [a, b] = await twoRunning(s);
		finish(s, a as LocalHelperRecord, "ALPHA-OK");
		finish(s, b as LocalHelperRecord, "BETA-OK");
		expect(s.woken).toEqual([]);
		s.host.turnEnded(root.id, { stopped: false });
		expect(s.woken).toHaveLength(1);
		expect(s.woken[0]).toContain("ALPHA-OK");
		expect(s.woken[0]).toContain("BETA-OK");
	});

	it("does not deliver a report again when the app's queue holds the wake", async () => {
		const s = setup();
		const [a, b] = await twoRunning(s);
		s.answerWakes("queued");
		finish(s, a as LocalHelperRecord, "ALPHA-OK");
		s.host.turnEnded(root.id, { stopped: false });
		// The queue's turn runs and ends; nothing is re-sent from the inbox.
		s.host.turnStarted(root.id);
		s.host.turnEnded(root.id, { stopped: false });
		finish(s, b as LocalHelperRecord, "BETA-OK");
		expect(s.woken.filter((text) => text.includes("ALPHA-OK"))).toHaveLength(1);
		expect(s.woken.filter((text) => text.includes("BETA-OK"))).toHaveLength(1);
	});

	it("keeps a declined wake's report and sends it on the next try", async () => {
		const s = setup();
		const [a] = await twoRunning(s);
		s.host.turnEnded(root.id, { stopped: false });
		s.answerWakes("declined");
		finish(s, a as LocalHelperRecord, "ALPHA-OK");
		expect(s.woken).toHaveLength(1);
		expect(s.host.hasWaiting(root.id)).toBe(true);
		s.answerWakes("started");
		s.host.retryWakes();
		expect(s.woken).toHaveLength(2);
		expect(s.woken[1]).toContain("ALPHA-OK");
		expect(s.host.hasWaiting(root.id)).toBe(false);
	});

	it("stores a report before delivering it and re-delivers it after a relaunch", async () => {
		const s = setup();
		const [a, b] = await twoRunning(s);
		// The lead is mid-turn: both reports are stored, none taken.
		finish(s, a as LocalHelperRecord, "ALPHA-OK");
		finish(s, b as LocalHelperRecord, "BETA-OK");
		expect(
			s.storage.get((a as LocalHelperRecord).id)?.pendingReport,
		).toBeTruthy();
		// The app is closed and opened again: a new host over the same store.
		const wokenAgain: string[] = [];
		const again = new LocalHelperHost({
			storage: s.storage,
			items: () => [],
			runTurn: () => undefined,
			wakeLead: (_root, text, ack) => {
				wokenAgain.push(text);
				ack("started");
			},
			stopTurn: () => undefined,
		});
		expect(again.recoverPending()).toBe(1);
		expect(wokenAgain).toHaveLength(1);
		expect(wokenAgain[0]).toContain("ALPHA-OK");
		expect(wokenAgain[0]).toContain("BETA-OK");
		// Taken by the started turn: nothing is stored any more.
		expect(
			s.storage.get((a as LocalHelperRecord).id)?.pendingReport,
		).toBeUndefined();
		expect(
			s.storage.get((b as LocalHelperRecord).id)?.pendingReport,
		).toBeUndefined();
	});

	it("clears a stored report when the lead's wait takes it", async () => {
		const s = setup();
		const [a] = await twoRunning(s);
		finish(s, a as LocalHelperRecord, "ALPHA-OK");
		expect(
			s.storage.get((a as LocalHelperRecord).id)?.pendingReport,
		).toBeTruthy();
		await s.host.subagent(root.id, "takeReport", [(a as LocalHelperRecord).id]);
		expect(
			s.storage.get((a as LocalHelperRecord).id)?.pendingReport,
		).toBeUndefined();
	});

	it("still delivers a report filed after a started wake when the store cannot be written, once the wake turn ends", async () => {
		const s = setup();
		const [a, b] = await twoRunning(s);
		s.host.turnEnded(root.id, { stopped: false });
		finish(s, a as LocalHelperRecord, "ALPHA-OK");
		expect(s.woken).toHaveLength(1);
		// The wake turn starts; Beta ends a few ms later while writes fail.
		s.host.turnStarted(root.id);
		const put = s.storage.put;
		s.storage.put = () => {
			throw new Error("database is locked");
		};
		finish(s, b as LocalHelperRecord, "BETA-OK");
		s.storage.put = put;
		s.host.turnEnded(root.id, { stopped: false });
		expect(s.woken).toHaveLength(2);
		expect(s.woken[1]).toContain("BETA-OK");
		expect(s.woken[1]).not.toContain("ALPHA-OK");
	});

	it("sends a report a lost inbox forgot from the store when the lead is at rest", async () => {
		const s = setup();
		const [a] = await twoRunning(s);
		s.host.turnEnded(root.id, { stopped: false });
		s.answerWakes("declined");
		finish(s, a as LocalHelperRecord, "ALPHA-OK");
		s.answerWakes("started");
		// Forget the inbox as a crash of the bookkeeping would; the store still has it.
		(s.host as unknown as { inbox: Map<string, unknown> }).inbox.clear();
		s.host.retryWakes();
		expect(s.woken).toHaveLength(2);
		expect(s.woken[1]).toContain("ALPHA-OK");
	});
});

describe("a helper that waits to be woken", () => {
	const CI = "Waiting for the CI run";
	async function waitingHelper(wait = false) {
		const s = setup();
		const tools = await s.tools();
		const asked = exec(tools.agent, {
			role: "researcher",
			title: "Watch CI",
			brief: "watch it",
			...(wait ? { wait: true } : {}),
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		const helper = s.started[0]?.helper as LocalHelperRecord;
		s.pending.add(helper.id);
		s.host.turnEnded(helper.id, { stopped: false, waitingFor: CI });
		return { ...s, helper, asked, agent_send: tools.agent_send };
	}

	it("sends its lead no report until it was woken and finished, then one", async () => {
		const s = await waitingHelper();
		s.host.turnEnded(root.id, { stopped: false });
		expect(s.woken).toEqual([]);
		expect(s.storage.get(s.helper.id)).toMatchObject({
			taskState: "waiting",
			waitingFor: CI,
		});
		expect(s.host.releaseStranded()).toBe(0);
		expect(s.host.wake(s.helper.id, "CI failed.")).toBe(true);
		expect(s.started.at(-1)).toMatchObject({
			helper: { id: s.helper.id, access: "read_only" },
			text: expect.stringContaining("CI failed."),
		});
		s.host.turnEnded(s.helper.id, {
			stopped: false,
			report: { summary: "CI failed in lint.", eventType: "completed" },
		});
		expect(s.woken).toHaveLength(1);
		expect(s.woken[0]).toContain("CI failed in lint.");
		expect(s.storage.get(s.helper.id)?.waitingFor).toBeUndefined();
		expect(s.ended).toContain(s.helper.id);
	});

	it("tells a lead that waits for it at once that it waits, and for what", async () => {
		const s = await waitingHelper(true);
		expect(JSON.stringify(await s.asked)).toContain("the CI run");
	}, 15_000);

	it.each(["the chat", "the helper"])(
		"ends its wakes when %s is stopped, and nothing wakes it after",
		async (stopped) => {
			const s = await waitingHelper();
			if (stopped === "the chat") s.host.stopTree(root.id);
			else s.host.stopHelper(s.helper.id);
			expect(s.ended).toContain(s.helper.id);
			expect(s.storage.get(s.helper.id)?.taskState).toBe("idle");
			expect(s.host.wake(s.helper.id, "CI failed.")).toBe(false);
			expect(s.started).toHaveLength(1);
			expect(s.host.waiting()).toEqual([]);
		},
	);

	it("finishes with what it has when nothing is left to wake it", async () => {
		const s = await waitingHelper();
		s.pending.clear();
		expect(s.host.releaseStranded()).toBe(1);
		expect(s.started).toHaveLength(2);
		expect(s.started[1]?.text).toContain("write your full report now");
		expect(s.host.releaseStranded()).toBe(0);
	});

	it("starts its next turn with a message of its lead's, as one at rest does", async () => {
		const s = await waitingHelper();
		const sent = (await exec(s.agent_send, {
			id: "1",
			message: "Watch the deploy too.",
		})) as { status: string };
		expect(sent.status).not.toContain("next step");
		expect(s.started.at(-1)?.text).toContain("Watch the deploy too.");
	});
});
