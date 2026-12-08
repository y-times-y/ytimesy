import { describe, expect, it } from "vitest";
import { localRevision } from "#/domain/local-route";
import { createLocalHelpers } from "./local-helper-runner";
import { memoryHelperStorage } from "./local-helpers";
import type { LocalSendRequest } from "./local-send";
import { TurnBoxTurnSession } from "./turn-box-client";

const identity = (sessionId: string, turnId: string) => ({
	id: turnId,
	session_id: sessionId,
	user_id: "u1",
	connection_id: null,
	connection_revision: localRevision("codex"),
	model_id: "gpt-test",
	lease_id: "lease",
	settings: {},
	failover: null,
	run_attempts: 0,
});

/** A standalone session whose own ports answer nothing: everything helper-related is the store's. */
const sessionFor = (sessionId: string, turnId: string) =>
	TurnBoxTurnSession.standalone(identity(sessionId, turnId), {
		ports: async (op) => {
			if (op === "sessionMetadata")
				return { id: sessionId, listedModelId: null, parentSessionId: null };
			return null;
		},
	});

function setup() {
	const storage = memoryHelperStorage();
	const ran: TurnBoxTurnSession[] = [];
	const submitted: LocalSendRequest[] = [];
	const stopped: string[] = [];
	let link: ReturnType<typeof createLocalHelpers>;
	link = createLocalHelpers({
		userId: "u1",
		storage,
		items: () => [],
		messages: () => [],
		facts: () => ({ folder: "/work/app", projectId: "p1", title: null }),
		run: async (session) => {
			ran.push(session);
			// What runDeviceTurn does around the turn.
			await link.attach(session);
			session.reportAtFinalize = {
				summary: "There are 2 entries.",
				eventType: "completed",
			};
			link.detach(session);
		},
		submitLead: async (request) => {
			submitted.push(request);
			return { started: true };
		},
		stopChat: (chatId) => {
			stopped.push(chatId);
			return true;
		},
	});
	return { link, storage, ran, submitted, stopped };
}

describe("the helper link of a local turn", () => {
	it("serves the helper ops to a turn that stays on this computer and runs the helper as its own chat", async () => {
		const s = setup();
		const lead = sessionFor("lead-1", "turn-1");
		await s.link.attach(lead);
		expect(lead.hasLocalHelpers()).toBe(true);
		// The tools' own calls, over the session's port.
		const [leadRecord] = (await lead.port("subagent", {
			dep: "tree",
			args: ["u1", "lead-1"],
		} as never)) as { id: string; listedModelId: string }[];
		expect(leadRecord).toMatchObject({
			id: "lead-1",
			listedModelId: "local/codex/gpt-test",
		});
		const child = (await lead.port("subagent", {
			dep: "openTask",
			args: [
				{
					userId: "u1",
					projectId: "p1",
					parentSessionId: "lead-1",
					title: "Count",
					harness: "api",
					modelId: "local/codex/gpt-test",
					prompt: "count the entries",
					placement: "shared",
					access: "read_only",
				},
			],
		} as never)) as { id: string };
		await lead.port("subagent", {
			dep: "saveSpec",
			args: [
				"u1",
				child.id,
				{ role: "researcher", budget: { steps: 40, minutes: 20, tokens: 100 } },
			],
		} as never);
		await lead.port("subagent", {
			dep: "start",
			args: [{ userId: "u1", sessionId: "lead-1" }, child.id],
		} as never);
		await new Promise((resolve) => setTimeout(resolve, 20));
	// The helper's turn ran as a standalone turn of its own chat, seeded with its brief.
		expect(s.ran).toHaveLength(1);
		const helperSession = s.ran[0] as TurnBoxTurnSession;
		expect(helperSession.turn.session_id).toBe(child.id);
		expect(helperSession.isStandalone).toBe(true);
		expect(helperSession.turn.model_id).toBe("gpt-test");
		// Its end filed the report with the lead (its turn ended before: it wakes).
		await new Promise((resolve) => setTimeout(resolve, 20));
		s.link.detach(lead);
		expect(s.submitted).toHaveLength(1);
		expect(s.submitted[0]).toMatchObject({
			chatId: "lead-1",
			modelId: "local/codex/gpt-test",
		});
		expect(s.submitted[0]?.text).toContain("There are 2 entries.");
		expect(s.storage.get(child.id)?.taskState).toBe("done");
	});

	it("gives nothing to a turn that is not on a local route", async () => {
		const s = setup();
		const other = TurnBoxTurnSession.standalone(
			{ ...identity("c", "t"), connection_revision: "cloud-rev" },
			{ ports: async () => null },
		);
		await s.link.attach(other);
		expect(other.hasLocalHelpers()).toBe(false);
	});

	it("stops a lead's helpers when its turn was stopped, whoever stopped it", async () => {
		const s = setup();
		const lead = sessionFor("lead-1", "turn-1");
		await s.link.attach(lead);
		const child = (await lead.port("subagent", {
			dep: "openTask",
			args: [
				{
					userId: "u1",
					projectId: "p1",
					parentSessionId: "lead-1",
					title: "Count",
					harness: "api",
					modelId: "local/codex/gpt-test",
					prompt: "x",
				},
			],
		} as never)) as { id: string };
		// A helper that has started and is running.
		s.storage.put({
			...(s.storage.get(child.id) as never),
			turnStatus: "running",
		});
		lead.cancelNow();
		s.link.detach(lead);
		expect(s.submitted).toEqual([]);
		void child;
	});
});
