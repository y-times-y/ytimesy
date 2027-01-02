import * as Crypto from "expo-crypto";
import { create } from "zustand";
import { DEFAULT_COMPOSER_HARNESS_ID } from "#/domain/agent-provider";
import type {
	PullRequestWriteAction,
	ReviewLineComment,
} from "#/domain/github-write";
import {
	type PullRequestDetail,
	type PullRequestTask,
	pullRequestFixMessage,
	type RepositoryPullRequest,
} from "#/domain/pull-request-review";
import { call, errorMessage, getJson, postJson } from "@/lib/api";
import type { Chat, Project } from "@/lib/chats";
import { harnessOf } from "@/lib/models";
import { readEach } from "@/lib/read-each";
import { mayReachAi } from "./ai-permission";
import { readOpenPulls, refresh, useApp } from "./app";
import { chatFor } from "./chat";

const PATH = "/api/github/pull-request";

export type PullState = "open" | "merged" | "closed";
type Lists = Readonly<Record<string, readonly RepositoryPullRequest[]>>;
/** Comments on lines, kept until the review they belong to is sent. */
type Draft = {
	/** The commit the lines were read on. */
	readonly headSha: string;
	readonly comments: readonly ReviewLineComment[];
};

/** What was last read, so a list or a page opens with it; open lists are the app's. */
export const usePulls = create<{
	readonly merged?: Lists;
	readonly closed?: Lists;
	readonly details: Readonly<Record<string, PullRequestDetail>>;
	readonly drafts: Readonly<Record<string, Draft>>;
}>(() => ({ details: {}, drafts: {} }));

export const pullKey = (projectId: string, number: number) =>
	`${projectId}#${number}`;

const repositoryOf = (project: Project) => ({
	installationId: project.installationId ?? 0,
	repositoryId: project.repositoryId ?? 0,
});

/** Throws only when no project's list could be read; otherwise shows the rest. */
export const readPulls = (state: PullState) =>
	state === "open"
		? readOpenPulls()
		: readEach(
				useApp
					.getState()
					.projects.filter(
						(project) => project.installationId && project.repositoryId,
					),
				async (project) => {
					const { pullRequests } = await getJson<{
						pullRequests: RepositoryPullRequest[];
					}>(PATH, { ...repositoryOf(project), state });
					return pullRequests;
				},
				(read) =>
					useApp.getState().signedIn &&
					usePulls.setState((before) => ({
						[state]: { ...before[state], ...read },
					})),
			);

function keep(project: Project, pull: PullRequestDetail) {
	if (!useApp.getState().signedIn) return;
	usePulls.setState(({ details }) => ({
		details: { ...details, [pullKey(project.id, pull.number)]: pull },
	}));
}

export async function readPull(project: Project, number: number) {
	keep(
		project,
		await getJson<PullRequestDetail>(PATH, {
			...repositoryOf(project),
			number,
		}),
	);
}

/** Changes it on GitHub as the person; the page then shows it as it is now. */
export async function writePull(
	project: Project,
	number: number,
	action:
		| PullRequestWriteAction
		| { readonly action: "ready" }
		| { readonly action: "merge"; readonly headSha: string },
) {
	const pull = await postJson<PullRequestDetail>(PATH, {
		...repositoryOf(project),
		number,
		...action,
	});
	keep(project, pull);
	if (action.action === "review") dropDraft(pullKey(project.id, number));
	void readOpenPulls().catch(() => undefined);
}

/** The person's approval, with the line comments they wrote, and then the merge. */
export async function approveAndMerge(
	project: Project,
	pull: PullRequestDetail,
) {
	const draft = usePulls.getState().drafts[pullKey(project.id, pull.number)];
	if (draft && draft.headSha !== pull.headSha)
		throw new Error(
			"New commits arrived since you commented. Open your review first.",
		);
	await writePull(project, pull.number, {
		action: "review",
		event: "APPROVE",
		body: "",
		headSha: pull.headSha,
		comments: draft?.comments ?? [],
	});
	try {
		await writePull(project, pull.number, {
			action: "merge",
			headSha: pull.headSha,
		});
	} catch (cause) {
		throw new Error(`Approved, but not merged. ${errorMessage(cause)}`);
	}
}

/** A line comment for the review being written. */
export function addToReview(
	key: string,
	headSha: string,
	comment: ReviewLineComment,
) {
	usePulls.setState(({ drafts }) => ({
		drafts: {
			...drafts,
			[key]: {
				headSha: drafts[key]?.headSha ?? headSha,
				comments: [...(drafts[key]?.comments ?? []), comment],
			},
		},
	}));
}

export function removeFromReview(key: string, comment: ReviewLineComment) {
	const draft = usePulls.getState().drafts[key];
	const comments = draft?.comments.filter((entry) => entry !== comment) ?? [];
	if (!draft || !comments.length) return dropDraft(key);
	usePulls.setState(({ drafts }) => ({
		drafts: { ...drafts, [key]: { ...draft, comments } },
	}));
}

export function dropDraft(key: string) {
	usePulls.setState(({ drafts }) => {
		const { [key]: _, ...rest } = drafts;
		return { drafts: rest };
	});
}

/** One id per job until it has started, so a repeated tap starts one thread. */
const starts = new Map<string, string>();

/**
 * Puts an agent on it: a fix goes to the thread that already works on it, all
 * else to a new one, on the model the person last chose. Null: not allowed to send.
 */
export async function startPullThread(
	project: Project,
	pull: PullRequestDetail,
	task: PullRequestTask,
	working?: Chat,
): Promise<string | null> {
	if (!(await mayReachAi())) return null;
	const key = `${task}:${pull.url}`;
	const requestId = starts.get(key) ?? Crypto.randomUUID();
	starts.set(key, requestId);
	const about = {
		fullName: project.fullName,
		number: pull.number,
		title: pull.title,
		url: pull.url,
	};
	const own = working?.listedModelId;
	let sessionId: string;
	if (task === "fix" && working && own) {
		const view = await call<{
			connection?: { status: string; message?: string };
		}>("send", {
			projectId: project.id,
			sessionId: working.id,
			harnessId: working.harnessId ?? harnessOf(own),
			text: pullRequestFixMessage(about),
			modelId: own,
			userMessageId: requestId,
		});
		if (view.connection?.status === "failed")
			throw new Error(
				view.connection.message ?? "The message was not sent. Try again.",
			);
		sessionId = working.id;
	} else {
		const model = chatFor(project.id, null).selectedModel()?.id;
		const started = await call<{ sessionId: string }>("startPullRequestChat", {
			projectId: project.id,
			harnessId: model ? harnessOf(model) : DEFAULT_COMPOSER_HARNESS_ID,
			...(model ? { modelId: model } : {}),
			requestId,
			task,
			...about,
		});
		sessionId = started.sessionId;
	}
	starts.delete(key);
	void refresh();
	return sessionId;
}

useApp.subscribe((state, before) => {
	if (before.signedIn && !state.signedIn) {
		usePulls.setState({ details: {}, drafts: {} }, true);
		starts.clear();
	}
});
