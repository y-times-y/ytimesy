import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SubagentRole } from "#/domain/subagent";
import { forkWriterWorkspace } from "../services/subagent-writer";
import { runClaudeCodeOnComputer } from "./device-claude-code";
import { ensureChatWorktree } from "./device-workspace";
import {
	localWorkspaceId,
	localWorkspaceMachines,
} from "./local-workspace-machines";

/**
 * A helper on Claude Code under any lead of this computer (a lead may choose
 * it as a helper's model): it works where the same helper on our own agent
 * would, and a writer's files reach its lead.
 */
const LEAD = "abcdef12-0000-4000-8000-00000000000a";
const HELPER = "12abcdef-0000-4000-8000-00000000000b";

/** Says where it runs and what it may not use, and leaves a file behind. */
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const after = (flag) => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : ''; };
process.stdin.resume();
process.stdin.on('end', () => {
  const seen = { cwd: process.cwd(), wip: fs.existsSync('wip.txt'), off: after('--disallowedTools'), model: after('--model'), effort: after('--effort'), side: after('--append-system-prompt').includes('side chat beside Main'), reads: after('--append-system-prompt').includes('Main is working right now, so only read') };
  if (process.env.WRITES) fs.writeFileSync('made.txt', 'made by the helper\\n');
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(seen), session_id: '11111111-1111-4111-8111-111111111111' }));
});
`;

let base: string;
beforeEach(() => {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-cc-h-")));
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

/** A chat's worktree with work it has not committed, and one helper below it. */
async function computer(role: SubagentRole) {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		HOME: base,
		YTIMESY_STATE_DIR: path.join(base, "state"),
		GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
		...(role === "writer" ? { WRITES: "1" } : {}),
	};
	fs.writeFileSync(
		path.join(base, "gitconfig"),
		"[user]\n\tname = Ada\n\temail = ada@example.com\n",
	);
	const folder = path.join(base, "app");
	fs.mkdirSync(folder);
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
	git(folder, "init", "--quiet", "-b", "main");
	fs.writeFileSync(path.join(folder, "README.md"), "# app\n");
	git(folder, "add", ".");
	git(folder, "commit", "--quiet", "-m", "first");
	const lead = await ensureChatWorktree(folder, LEAD, env);
	fs.writeFileSync(path.join(lead.directory, "wip.txt"), "not committed\n");
	const bin = path.join(base, "claude");
	fs.writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
	const at = new Date().toISOString();
	const chat = {
		userId: "u1",
		projectId: "p1",
		harness: "api",
		items: [],
		turnStatus: "running",
		createdAt: at,
		updatedAt: at,
	};
	const leadChat = {
		...chat,
		id: LEAD,
		title: "Lead",
		parentSessionId: null,
		providerRef: null,
		listedModelId: "local/codex/gpt-test",
	};
	const fork =
		role === "writer"
			? await forkWriterWorkspace({
					machines: localWorkspaceMachines({ env }),
					parentVm: localWorkspaceId(lead.directory),
					slug: "ytimesy-ag-abcdef12",
				})
			: null;
	const helper = {
		...chat,
		id: HELPER,
		title: "Help",
		parentSessionId: LEAD,
		agentRole: role,
		agentBudget: { steps: 40, minutes: 20, tokens: 100_000 },
		listedModelId: "local/claude-code/haiku",
		taskPlacement: fork ? "fresh" : "shared",
		providerRef: fork?.vm ?? null,
		agentFork: fork
			? { vmId: fork.vm, base: fork.base, parentHead: fork.parentHead }
			: null,
	};
	return {
		env,
		bin,
		folder,
		lead: lead.directory,
		git,
		leadChat,
		helper,
		fork,
	};
}

async function runHelper(
	mac: Awaited<ReturnType<typeof computer>>,
	answered: (messages: unknown) => void = () => undefined,
) {
	const merged: Record<string, unknown>[] = [];
	const session = {
		turn: {
			id: "turn-1",
			session_id: HELPER,
			user_id: "u1",
			model_id: "haiku",
			settings: { reasoning: "high" },
		},
		reportAtFinalize: undefined as
			| { summary: string; eventType: string }
			| undefined,
		history: async () => ({
			items: [{ kind: "userMessage", id: "u1", text: "help" }],
			messages: [{ role: "user", content: "help" }],
		}),
		port: async (op: string, args: { dep?: string; args?: unknown[] }) => {
			if (op === "devicePlacement") return { folder: mac.folder };
			if (op === "sessionMetadata")
				return (args as { sessionId?: string }).sessionId === LEAD
					? mac.leadChat
					: mac.helper;
			if (op === "deviceModels") return { models: [] };
			if (op !== "subagent") return null;
			if (args.dep === "ancestors") return [mac.leadChat];
			if (args.dep === "tree") return [mac.leadChat, mac.helper];
			if (args.dep === "mergeFork")
				merged.push(args.args?.[1] as Record<string, unknown>);
			return null;
		},
		renew: async () => "ok",
		contentStaysHereNow: () => true,
		hasLocalHelpers: () => true,
		publishProgress: () => undefined,
		finalize: async (_state: string, _items: unknown, messages?: unknown) => {
			answered(messages);
			return "completed";
		},
	};
	const outcome = await runClaudeCodeOnComputer(
		session as never,
		{
			allowed: () => true,
			bin: mac.bin,
			env: mac.env,
			pollMs: 50,
			detectVersion: async () => null,
		} as never,
	);
	return { outcome, report: session.reportAtFinalize?.summary ?? "", merged };
}

const seenBy = (report: string) =>
	JSON.parse(report.slice(report.indexOf("{"), report.indexOf("}") + 1)) as {
		cwd: string;
		wip: boolean;
		off: string;
		model: string;
		effort: string;
		side: boolean;
		reads: boolean;
	};

it("a writer works in its own copy of the lead's checkout and its files reach the lead", async () => {
	const mac = await computer("writer");
	const { outcome, report, merged } = await runHelper(mac);
	expect(outcome).toBe("completed");
	const seen = seenBy(report);
	expect(localWorkspaceId(seen.cwd)).toBe(mac.fork?.vm);
	expect(seen).toMatchObject({ wip: true, model: "haiku", effort: "high" });
	expect(report).toContain("were applied to your checkout");
	expect(fs.readFileSync(path.join(mac.lead, "made.txt"), "utf8")).toBe(
		"made by the helper\n",
	);
	expect(merged.at(-1)).toMatchObject({ patchError: null });
}, 60_000);

it("a reader looks at the lead's own checkout, without the file editing tools, and commits nothing", async () => {
	const mac = await computer("researcher");
	const head = mac.git(mac.lead, "rev-parse", "HEAD");
	const { outcome, report } = await runHelper(mac);
	expect(outcome).toBe("completed");
	const seen = seenBy(report);
	expect(seen).toMatchObject({ cwd: mac.lead, wip: true });
	expect(seen.off.split(",")).toEqual(
		expect.arrayContaining(["Write", "Edit", "MultiEdit", "NotebookEdit"]),
	);
	expect(mac.git(mac.lead, "rev-parse", "HEAD")).toBe(head);
	expect(mac.git(mac.lead, "status", "--porcelain")).toBe("?? wip.txt");
}, 60_000);

it.each([
	["running", true],
	["idle", false],
])(
	"a side chat works in Main's own checkout, and only reads while Main is %s",
	async (mainStatus, readsOnly) => {
		const mac = await computer("researcher");
		Object.assign(mac.leadChat, { turnStatus: mainStatus });
		Object.assign(mac.helper, {
			agentRole: "writer",
			agentBudget: { sideChat: true },
		});
		const before = mac.git(mac.lead, "rev-parse", "HEAD");
		let said = "";
		const { outcome } = await runHelper(mac, (messages) => {
			said = String((messages as { content: unknown }[]).at(-1)?.content);
		});
		expect(outcome).toBe("completed");
		const seen = seenBy(said);
		expect(fs.realpathSync(seen.cwd)).toBe(fs.realpathSync(mac.lead));
		expect(seen).toMatchObject({ wip: true, side: true, reads: readsOnly });
		// It commits nothing: Main publishes this checkout.
		expect(mac.git(mac.lead, "rev-parse", "HEAD")).toBe(before);
	},
	60_000,
);
