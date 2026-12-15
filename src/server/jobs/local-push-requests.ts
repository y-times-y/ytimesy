import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
	PUSH_CARD_LIFETIME_MS,
	type PushAnswer,
	type PushCardState,
} from "#/domain/push-approval";
import type { gitPushRequests } from "../adapters/git-push-requests";
import { REFUSED_PUSH_FILE } from "./local-git-guard";

/**
 * Push approval for a chat on this computer (docs/local-execution.md). The
 * git guard refuses the agent's push to the default branch and leaves it in
 * the chat worktree's git directory; request_push_approval turns it into a
 * request kept in the same place (one small file per card), and the card's
 * Approve or Deny is answered by the desktop app from that file. Nothing of
 * it needs the server: a chat whose content stays on this computer has no
 * row to keep it in.
 */

const REQUESTS_DIRECTORY = "ytimesy-push-requests";
const REQUEST_ID = /^[0-9a-f-]{8,64}$/i;
/** An Approve whose push never answered (the app quit) is given up after this long. */
const PUSH_STALLED_MS = 5 * 60_000;

export const LOCAL_PUSH_UNAVAILABLE = "This push card is no longer available.";
export const LOCAL_MAIN_MOVED = (branch: string) =>
	`${branch} has moved; ask the agent to rebase`;

/** What the git guard refused: the repository, the branch, and the commit it would move there. */
export type RefusedPushRecord = {
	readonly owner: string;
	readonly name: string;
	readonly branch: string;
	readonly oldId: string;
	readonly newId: string;
};

/** One card's request, as kept beside the worktree. */
export type LocalPushRequest = RefusedPushRecord & {
	readonly id: string;
	/** When the card was posted (ms). */
	readonly requestedAt: number;
	/** When Approve claimed it (ms); once, so a second click never pushes again. */
	readonly approvedAt?: number;
	readonly answer?: PushAnswer;
	readonly detail?: string;
};

function requestFile(gitDir: string, id: string) {
	return REQUEST_ID.test(id)
		? path.join(gitDir, REQUESTS_DIRECTORY, `${id}.json`)
		: null;
}

export async function recordLocalPushRequest(
	gitDir: string,
	request: RefusedPushRecord & { readonly id: string },
	now = Date.now(),
) {
	const file = requestFile(gitDir, request.id);
	if (!file) throw new Error("Invalid push request.");
	await fs.promises.mkdir(path.dirname(file), { recursive: true });
	const saved: LocalPushRequest = {
		id: request.id,
		owner: request.owner,
		name: request.name,
		branch: request.branch,
		oldId: request.oldId,
		newId: request.newId,
		requestedAt: now,
	};
	await fs.promises.writeFile(file, JSON.stringify(saved));
}

export async function readLocalPushRequest(
	gitDir: string,
	id: string,
): Promise<LocalPushRequest | null> {
	const file = requestFile(gitDir, id);
	if (!file) return null;
	const raw = await fs.promises.readFile(file, "utf8").catch(() => null);
	if (!raw) return null;
	try {
		const value = JSON.parse(raw) as LocalPushRequest;
		return value.id === id && value.owner && value.branch && value.newId
			? value
			: null;
	} catch {
		return null;
	}
}

async function saveLocalPushRequest(gitDir: string, request: LocalPushRequest) {
	const file = requestFile(gitDir, request.id);
	if (!file) throw new Error(LOCAL_PUSH_UNAVAILABLE);
	await fs.promises.writeFile(file, JSON.stringify(request));
}

/** What a card shows: its answer, expired once a day has passed, else pending. */
export function localPushCardState(
	request: LocalPushRequest,
	now: number,
): PushCardState {
	if (request.answer)
		return { answer: request.answer, detail: request.detail ?? "" };
	if (now - request.requestedAt > PUSH_CARD_LIFETIME_MS)
		return { answer: "expired", detail: "no answer within 24 hours" };
	return { answer: "pending" };
}

/** The request's state as the card asks for it; the card's own id is unknown here: throws. */
export async function localPushStatus(
	gitDir: string,
	id: string,
	now: () => number = Date.now,
): Promise<PushCardState> {
	const request = await readLocalPushRequest(gitDir, id);
	if (!request) throw new Error(LOCAL_PUSH_UNAVAILABLE);
	const state = localPushCardState(request, now());
	if (state.answer === "expired" && !request.answer)
		await saveLocalPushRequest(gitDir, {
			...request,
			answer: "expired",
			detail: state.detail,
		});
	return state;
}

/**
 * The answer to a card: Approve pushes that exact commit (once) with the
 * `push` given, Deny leaves it where it is. The answer is kept, so the card
 * shows it after a restart and a second click does nothing.
 */
export async function answerLocalPush(input: {
	gitDir: string;
	id: string;
	action: "push" | "cancel";
	now?: () => number;
	push: (
		request: LocalPushRequest,
	) => Promise<{ answer: "pushed" | "outdated" | "failed"; detail: string }>;
}): Promise<PushCardState> {
	const now = input.now ?? Date.now;
	const request = await readLocalPushRequest(input.gitDir, input.id);
	if (!request) throw new Error(LOCAL_PUSH_UNAVAILABLE);
	const state = await localPushStatus(input.gitDir, input.id, now);
	if (state.answer !== "pending") return state;
	const settle = async (answer: PushAnswer, detail: string) => {
		await saveLocalPushRequest(input.gitDir, { ...request, answer, detail });
		return { answer, detail } as PushCardState;
	};
	if (input.action === "cancel") return settle("cancelled", "");
	if (request.approvedAt && now() - request.approvedAt < PUSH_STALLED_MS)
		return { answer: "pending" };
	await saveLocalPushRequest(input.gitDir, { ...request, approvedAt: now() });
	let outcome: { answer: "pushed" | "outdated" | "failed"; detail: string };
	try {
		outcome = await input.push(request);
	} catch (error) {
		outcome = {
			answer: "failed",
			detail: error instanceof Error ? error.message : "the push could not run",
		};
	}
	return settle(
		outcome.answer,
		outcome.answer === "pushed"
			? request.newId.slice(0, 7)
			: outcome.answer === "outdated"
				? LOCAL_MAIN_MOVED(request.branch)
				: outcome.detail.slice(0, 300),
	);
}

/** The refused push the guard left in this worktree, once (it is taken), with the git directory it was in. */
export async function takeRefusedPush(cwd: string | undefined) {
	if (!cwd) return null;
	const gitDir = await new Promise<string>((resolve) =>
		execFile(
			"git",
			["rev-parse", "--absolute-git-dir"],
			{ cwd, timeout: 30_000, killSignal: "SIGKILL" },
			(error, out) => resolve(error ? "" : out.trim()),
		),
	);
	if (!gitDir) return null;
	const file = path.join(gitDir, REFUSED_PUSH_FILE);
	const raw = await fs.promises.readFile(file, "utf8").catch(() => null);
	if (!raw) return null;
	await fs.promises.rm(file, { force: true });
	try {
		const value = JSON.parse(raw) as Record<string, unknown>;
		const text = (key: string) =>
			typeof value[key] === "string" ? (value[key] as string) : "";
		const record: RefusedPushRecord = {
			owner: text("owner"),
			name: text("name"),
			branch: text("branch"),
			oldId: text("oldId"),
			newId: text("newId"),
		};
		return record.owner && record.name && record.branch
			? { record, gitDir }
			: null;
	} catch {
		return null;
	}
}

type RequestPort = Pick<
	typeof gitPushRequests,
	"latestRefused" | "markRequested"
>;

/**
 * request_push_approval's two questions for a turn on this computer: the
 * refused push (asked of the chat's store through `port`, which gives it a
 * card id; also kept beside the worktree so the app can answer the card
 * without the server) and the card being posted.
 */
export function devicePushRequests(input: {
	port: (op: "deviceRefusedPush", args: RefusedPushRecord) => Promise<unknown>;
	take: () => Promise<{ record: RefusedPushRecord; gitDir: string } | null>;
	markRequested?: (requestId: string) => Promise<boolean>;
}): RequestPort {
	return {
		latestRefused: async (wanted) => {
			const taken = await input.take();
			if (
				!taken ||
				taken.record.branch !== wanted.branch ||
				taken.record.owner.toLowerCase() !== wanted.owner.toLowerCase() ||
				taken.record.name.toLowerCase() !== wanted.name.toLowerCase()
			)
				return null;
			const row = (await input.port(
				"deviceRefusedPush",
				taken.record,
			)) as Awaited<ReturnType<RequestPort["latestRefused"]>>;
			if (row) await recordLocalPushRequest(taken.gitDir, row);
			return row;
		},
		markRequested: async (_userId, requestId) =>
			input.markRequested ? input.markRequested(requestId) : true,
	};
}
