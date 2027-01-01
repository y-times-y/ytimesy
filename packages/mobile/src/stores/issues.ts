import * as Crypto from "expo-crypto";
import { create } from "zustand";
import { DEFAULT_COMPOSER_HARNESS_ID } from "#/domain/agent-provider";
import type {
	IssueDetail,
	IssueState,
	IssueSummary,
	IssueWriteAction,
} from "#/domain/github-issues";
import { call, getJson, postJson } from "@/lib/api";
import type { Project } from "@/lib/chats";
import { harnessOf } from "@/lib/models";
import { mayReachAi } from "./ai-permission";
import { refresh, useApp } from "./app";
import { chatFor } from "./chat";

const PATH = "/api/github/issue";

type Lists = Readonly<Record<string, readonly IssueSummary[]>>;

/** Each project's issues, kept so the list opens with what it last showed. */
export const useIssues = create<Partial<Record<IssueState, Lists>>>(() => ({}));

const repositoryOf = (project: Project) => ({
	installationId: project.installationId ?? 0,
	repositoryId: project.repositoryId ?? 0,
});

/** Projects whose issues can be read: those with a repository on GitHub. */
export const withIssues = (projects: readonly Project[]) =>
	projects.filter((project) => project.installationId && project.repositoryId);

/** Throws only when no project's list could be read; otherwise shows the rest. */
export async function readIssues(state: IssueState) {
	const lists = await Promise.allSettled(
		withIssues(useApp.getState().projects).map(async (project) => {
			const { issues } = await getJson<{ issues: IssueSummary[] }>(PATH, {
				...repositoryOf(project),
				state,
			});
			return [project.id, issues] as const;
		}),
	);
	const read = lists.flatMap((list) =>
		list.status === "fulfilled" ? [list.value] : [],
	);
	const failed = lists.find((list) => list.status === "rejected");
	if (failed && !read.length) throw failed.reason;
	if (!useApp.getState().signedIn) return;
	useIssues.setState((before) => ({
		[state]: { ...before[state], ...Object.fromEntries(read) },
	}));
}

export const readIssue = (project: Project, number: number) =>
	getJson<IssueDetail>(PATH, { ...repositoryOf(project), number });

/** Changes it on GitHub as the person; the answer is the issue as it is now. */
export async function writeIssue(project: Project, action: IssueWriteAction) {
	const issue = await postJson<IssueDetail>(PATH, {
		...repositoryOf(project),
		...action,
	});
	void readIssues("open").catch(() => undefined);
	if (action.action === "state")
		void readIssues("closed").catch(() => undefined);
	return issue;
}

/** One id per issue until it has started, so a repeated tap starts one thread. */
const starts = new Map<string, string>();

/** A new thread that works on it, on the model the person last chose. Null: not allowed to send. */
export async function startIssueThread(project: Project, issue: IssueDetail) {
	if (!(await mayReachAi())) return null;
	const model = chatFor(project.id, null).selectedModel()?.id;
	const requestId = starts.get(issue.url) ?? Crypto.randomUUID();
	starts.set(issue.url, requestId);
	const { sessionId } = await call<{ sessionId: string }>("startIssueChat", {
		projectId: project.id,
		harnessId: model ? harnessOf(model) : DEFAULT_COMPOSER_HARNESS_ID,
		...(model ? { modelId: model } : {}),
		requestId,
		number: issue.number,
		title: issue.title,
		url: issue.url,
	});
	starts.delete(issue.url);
	void refresh();
	return sessionId;
}

useApp.subscribe((state, before) => {
	if (before.signedIn && !state.signedIn) {
		useIssues.setState({}, true);
		starts.clear();
	}
});
