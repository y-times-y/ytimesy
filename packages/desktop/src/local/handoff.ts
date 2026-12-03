/**
 * The desktop's local side, without Electron: the sessions on this computer,
 * and continuing one in ytimesy's cloud. Continuing runs the published CLI's
 * own import (`runContinue`), so the desktop and `npx ytimesy continue` push,
 * redact and upload the same way; only the session is picked from a list
 * instead of from the folder the command runs in.
 */
import os from "node:os";
import path from "node:path";
import type {
	HandoffChoices,
	HandoffPlanView,
	HandoffRequest,
	HandoffResult,
	LocalSessionList,
	LocalSessionSummary,
} from "../../../../src/domain/desktop-bridge.ts";
import type { AgentTool } from "../../../../src/local-sessions/index.ts";
import { AGENT_TOOLS } from "../../../../src/local-sessions/types.ts";
import { main } from "../../../ytimesy-cli/src/cli.ts";
import type { Io } from "../../../ytimesy-cli/src/continue.ts";
import type {
	DoneReport,
	ErrorReport,
	NeedsReport,
	PlanReport,
} from "../../../ytimesy-cli/src/report.ts";
import {
	localAgent,
	machineCandidates,
} from "../../../ytimesy-cli/src/sessions.ts";

/** The newest sessions the list shows; older ones are rarely continued. */
export const LISTED_SESSIONS = 200;

export type LocalContext = {
	readonly home: string;
	readonly env: Record<string, string | undefined>;
	/** The ytimesy server the page came from (the code belongs to it). */
	readonly api: string;
	readonly version: string;
	/** Tests pin these (see Io). */
	readonly sqlite?: boolean;
};

function displayPath(folder: string, home: string) {
	if (folder === home) return "~";
	return folder.startsWith(`${home}${path.sep}`)
		? `~${folder.slice(home.length)}`
		: folder;
}

/** `owner/name` is GitHub; the readers write other hosts as `host/path`. */
function githubRepository(remote: string | undefined) {
	return remote && /^[^/.]+\/[^/]+$/.test(remote) ? remote : null;
}

export function listLocalSessions(context: LocalContext): LocalSessionList {
	const { all, withoutFolder } = machineCandidates({
		home: context.home,
		...(context.sqlite === undefined ? {} : { sqlite: context.sqlite }),
	});
	const sessions: LocalSessionSummary[] = [...all]
		.sort((a, b) => b.updatedAt - a.updatedAt)
		.slice(0, LISTED_SESSIONS)
		.map((candidate) => ({
			tool: candidate.tool,
			agent: localAgent(candidate.tool),
			id: candidate.id,
			title: candidate.title?.trim() || null,
			folder: candidate.folder,
			display: displayPath(candidate.folder, context.home),
			repository: githubRepository(candidate.git?.remote),
			branch: candidate.git?.branch ?? null,
			updatedAt: candidate.updatedAt,
			messages: candidate.messages,
			bytes: candidate.bytes,
		}));
	return { sessions, withoutFolder };
}

function agentTool(tool: string): AgentTool {
	if ((AGENT_TOOLS as readonly string[]).includes(tool))
		return tool as AgentTool;
	throw new Error(`Unknown agent: ${tool}`);
}

/** The CLI's flags for the user's choices; `planOnly` makes it print the plan. */
export function continueArguments(input: {
	readonly code: string;
	readonly api: string;
	readonly folder: string;
	readonly choices: HandoffChoices;
	readonly planOnly: boolean;
}) {
	const args = [
		"continue",
		"--code",
		input.code,
		"--scope",
		"session",
		"--api",
		input.api,
		"--json",
	];
	if (input.planOnly) args.push("--plan");
	const choices = input.choices;
	args.push(choices.pushUntracked ? "--yes-untracked" : "--no-untracked");
	if (choices.pushUntracked && choices.allowPublic) args.push("--yes-public");
	if (choices.secretNames.length)
		args.push("--secrets", choices.secretNames.join(","));
	else args.push("--no-secrets");
	if (choices.createRepository)
		args.push("--create-repo", `${input.folder}=${choices.createRepository}`);
	return args;
}

/** The plan as the page shows it (the CLI's report has more than it needs). */
export function planView(report: PlanReport): HandoffPlanView {
	const group =
		report.groups.find((candidate) => candidate.continued) ?? report.groups[0];
	const target: HandoffPlanView["target"] =
		group?.action === "grant-access"
			? {
					kind: "grant-access",
					repository: group.repository ?? "",
					connectUrl: group.connectUrl ?? "",
				}
			: group?.action === "no-repository"
				? {
						kind: "no-repository",
						reason: group.reason ?? "no-git",
						canCreateRepository: group.canCreateRepository ?? false,
						suggestedName: group.suggestedName ?? "",
					}
				: {
						kind: "project",
						repository: group?.repository ?? "",
						projectName: group?.projectName ?? group?.repository ?? "",
						newProject: group?.newProject ?? false,
					};
	const branch = report.branch;
	return {
		session: {
			agentName: report.session.tool,
			title: report.session.title,
			folder: report.session.folder,
			messages: report.session.messages,
		},
		target,
		branch: branch
			? {
					name: branch.branch,
					from: branch.from,
					visibility: branch.visibility,
					trackedChanged: branch.trackedChanged,
					untracked: branch.wholeFolder ? [] : branch.untrackedToPush,
					skipped: branch.skipped.length,
					wholeFolder: branch.wholeFolder,
				}
			: null,
		secretNames: [...new Set(Object.values(report.secrets).flat())],
		needs: report.needs,
	};
}

type CliReport =
	| PlanReport
	| DoneReport
	| NeedsReport
	| ErrorReport
	| { step: "cancelled"; status: string; message: string };

export function resultFromReport(report: CliReport): HandoffResult {
	switch (report.step) {
		case "plan":
			return { step: "plan", plan: planView(report) };
		case "needs-decision":
			return { step: "needs-decision", needs: report.needs };
		case "done":
			return {
				step: "done",
				done: {
					openUrl: report.openUrl,
					repository: report.repository,
					branch: report.branch,
					pushed: report.pushed.length,
					skipped: report.skipped.length,
					secrets: report.secrets,
				},
			};
		case "cancelled":
			return { step: "cancelled" };
		case "error":
			return { step: "error", error: report.error, next: report.next };
	}
}

/**
 * Runs the CLI's `continue` for the picked session and returns its JSON
 * report as the page's result; progress lines go to `onProgress`.
 */
export async function runHandoff(
	context: LocalContext,
	request: HandoffRequest,
	mode: "plan" | "run" | "cancel",
	onProgress: (line: string) => void = () => {},
): Promise<HandoffResult> {
	let folder = context.home;
	let tool: AgentTool;
	try {
		tool = agentTool(request.session.tool);
	} catch (error) {
		return {
			step: "error",
			error: (error as Error).message,
			next: "Refresh the list and pick another session.",
		};
	}
	if (mode !== "cancel") {
		const picked = machineCandidates({
			home: context.home,
			...(context.sqlite === undefined ? {} : { sqlite: context.sqlite }),
		}).all.find(
			(candidate) =>
				candidate.tool === tool && candidate.id === request.session.id,
		);
		if (!picked)
			return {
				step: "error",
				error:
					"That session is no longer on this computer, or has no messages.",
				next: "Refresh the list and pick another session.",
			};
		// The CLI pushes the repository it runs in: the session's own folder.
		folder = picked.cwd || picked.folder;
	}
	const output: string[] = [];
	const io: Io = {
		env: context.env,
		cwd: folder,
		home: context.home,
		stdout: (text) => output.push(text),
		stderr: (text) => onProgress(text),
		// Not run by an agent: nothing to detect from parent processes.
		ancestors: () => [],
		...(context.sqlite === undefined ? {} : { sqlite: context.sqlite }),
		session: { tool, id: request.session.id },
		client: "ytimesy-desktop",
		version: context.version,
	};
	const args =
		mode === "cancel"
			? ["continue", "--code", request.code, "--json", "--cancel"]
			: continueArguments({
					code: request.code,
					api: context.api,
					folder,
					// The plan is made with the same choices, so its `needs` hold only
					// what those choices leave open.
					choices: request.choices,
					planOnly: mode === "plan",
				});
	await main(args, io);
	const last = output.at(-1);
	if (!last)
		return {
			step: "error",
			error: "The import printed nothing.",
			next: "Try again.",
		};
	try {
		return resultFromReport(JSON.parse(last) as CliReport);
	} catch {
		return { step: "error", error: last.slice(0, 500), next: "Try again." };
	}
}

export function processContext(api: string, version: string): LocalContext {
	return {
		home: os.homedir(),
		// An app has no terminal for git to ask a password in: without this a
		// push that needs one waits forever. Credential helpers (the macOS
		// keychain, Git Credential Manager) still answer.
		env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
		api,
		version,
	};
}
