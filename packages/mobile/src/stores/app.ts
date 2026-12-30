import { create } from "zustand";
import type { ArchivedItem } from "#/domain/archive";
import type { RepositoryPullRequest } from "#/domain/pull-request-review";
import type { ListedPullRequest } from "#/domain/sidebar-pr";
import {
	ApiError,
	call,
	deleteAccountCall,
	errorMessage,
	getJson,
	postJson,
	setSession,
	watchSession,
} from "@/lib/api";
import {
	type Chat,
	isRunning,
	listedChats,
	type Project,
	type SeenMarks,
	withSeen,
} from "@/lib/chats";
import { DEV_SESSION } from "@/lib/config";
import { loadSession, storeSession } from "@/lib/sign-in";
import { clearStored, readStored, writeStored } from "@/lib/storage";

export type Account = {
	readonly id: string;
	readonly name: string;
	readonly email: string;
	readonly image: string | null;
};

type Saved = {
	readonly account: Account | null;
	readonly projects: readonly Project[];
	readonly chats: readonly Chat[];
	readonly pulls: Readonly<Record<string, readonly ListedPullRequest[]>>;
};

type AppState = Saved & {
	readonly signedIn: boolean;
	/** A list has been shown: this run's, or the one saved by the last. */
	readonly loaded: boolean;
	readonly error: string | null;
	readonly seen: SeenMarks;
	/** Open pull requests per project, for the Pull requests tab. */
	readonly openPulls: Readonly<
		Record<string, readonly RepositoryPullRequest[]>
	>;
	readonly pullsLoaded: boolean;
};

const HOME_KEY = "home";
const SEEN_KEY = "seen";
const PULLS_READ_EVERY_MS = 60_000;
const REFRESH_MS = { working: 4_000, idle: 15_000 } as const;

const EMPTY: Saved = { account: null, projects: [], chats: [], pulls: {} };

const openedSession = DEV_SESSION ?? loadSession();
setSession(openedSession);
const saved = openedSession ? readStored<Saved>(HOME_KEY) : null;

function firstSeen(): SeenMarks {
	const stored = readStored<SeenMarks>(SEEN_KEY);
	if (stored) return stored;
	// Only replies after the first run count as unread.
	const fresh = { since: Date.now(), at: {} };
	writeStored(SEEN_KEY, fresh);
	return fresh;
}

export const useApp = create<AppState>(() => ({
	...(saved ?? EMPTY),
	signedIn: openedSession !== null,
	loaded: saved !== null,
	error: null,
	seen: firstSeen(),
	openPulls: {},
	pullsLoaded: false,
}));

const { setState: set, getState: get } = useApp;

function signedOut() {
	stopRefreshing();
	clearStored();
	set({
		...EMPTY,
		signedIn: false,
		loaded: false,
		error: null,
		openPulls: {},
		pullsLoaded: false,
		seen: firstSeen(),
	});
}

watchSession((session) => {
	if (!DEV_SESSION) void storeSession(session);
	if (session === null) signedOut();
});

export async function adoptSession(session: string) {
	await storeSession(session);
	setSession(session);
	set({ signedIn: true });
}

export async function signOut() {
	// The phone is signed out even when the server cannot be told.
	await postJson("/api/auth/sign-out", {}).catch(() => undefined);
	setSession(null);
	await storeSession(null);
	signedOut();
}

/** Throws, still signed in, when the server did not delete it. */
export async function deleteAccount(confirmation: string) {
	await deleteAccountCall(confirmation);
	setSession(null);
	await storeSession(null);
	signedOut();
}

let pullsReadAt = 0;

/** The pull request lists come from GitHub: read at most once a minute. */
async function readPulls(projects: readonly Project[]) {
	if (Date.now() - pullsReadAt < PULLS_READ_EVERY_MS) return;
	pullsReadAt = Date.now();
	const lists = await Promise.all(
		projects.map(async (project) => {
			if (!project.installationId || !project.repositoryId) return null;
			const answer = await getJson<{ pullRequests: ListedPullRequest[] }>(
				"/api/github/pull-requests",
				{
					installationId: project.installationId,
					repositoryId: project.repositoryId,
				},
			).catch(() => null);
			return answer && ([project.id, answer.pullRequests] as const);
		}),
	);
	const read = Object.fromEntries(lists.filter((list) => list !== null));
	set(({ pulls }) => ({ pulls: { ...pulls, ...read } }));
}

function save() {
	const { account, projects, chats, pulls } = get();
	writeStored(HOME_KEY, { account, projects, chats, pulls } satisfies Saved);
}

let refreshing: Promise<void> | null = null;

/** Reads the projects, their chats and the account. Joins a read in progress. */
export function refresh(): Promise<void> {
	refreshing ??= readHome().finally(() => {
		refreshing = null;
	});
	return refreshing;
}

async function readHome() {
	try {
		const account = getJson<{ user: Account }>("/api/account").catch(
			() => null,
		);
		const projects = await getJson<Project[]>("/api/projects");
		const before = get().chats;
		const failures: unknown[] = [];
		const lists = await Promise.all(
			projects.map(async ({ id: projectId }) => {
				try {
					const chats = await call<Omit<Chat, "projectId">[]>("listChats", {
						projectId,
					});
					return chats.map((chat): Chat => ({ ...chat, projectId }));
				} catch (error) {
					if (error instanceof ApiError && error.kind === "signed-out")
						throw error;
					// One project's failure keeps its last list, and is said.
					failures.push(error);
					return before.filter((chat) => chat.projectId === projectId);
				}
			}),
		);
		if (!get().signedIn) return;
		const user = (await account)?.user;
		const chats = listedChats(lists.flat());
		const failed = failures.length > 0;
		set({
			projects,
			chats,
			// An empty list that could not be read is a failure, not "no threads".
			loaded: get().loaded || !failed || chats.length > 0,
			error: failed ? errorMessage(failures[0]) : null,
			...(user ? { account: user } : {}),
		});
		save();
		void readPulls(projects).then(save);
	} catch (error) {
		if (error instanceof ApiError && error.kind === "signed-out") return;
		set({ error: errorMessage(error) });
	}
}

/** A project made here: in the list at once, and in what the server says next. */
export async function projectAdded(project: Project) {
	// A read that began before it was made would take it off the list again.
	await refreshing;
	set(({ projects }) => ({
		projects: [...projects.filter(({ id }) => id !== project.id), project],
	}));
	save();
	void refresh();
}

let loop: ReturnType<typeof setTimeout> | null = null;

/** Keeps the list current while the app is in front: often while something works. */
export function startRefreshing() {
	if (loop) return;
	const next = async () => {
		await refresh();
		if (!loop) return;
		const working = get().chats.some(isRunning);
		loop = setTimeout(next, working ? REFRESH_MS.working : REFRESH_MS.idle);
	};
	loop = setTimeout(next, 0);
}

export function stopRefreshing() {
	if (loop) clearTimeout(loop);
	loop = null;
}

export function markSeen(chat: Chat) {
	const seen = withSeen(get().seen, chat, get().chats);
	set({ seen });
	writeStored(SEEN_KEY, seen);
}

/** An open chat tells the list what it learned, so its row is right at once. */
export function noteChat(id: string, patch: Partial<Chat>) {
	set(({ chats }) => ({
		chats: chats.map((chat) => (chat.id === id ? { ...chat, ...patch } : chat)),
	}));
}

export async function archive(chat: Chat) {
	const before = get().chats;
	set({ chats: before.filter(({ id }) => id !== chat.id) });
	try {
		await call("archiveChat", {
			projectId: chat.projectId,
			sessionId: chat.id,
		});
	} catch (error) {
		set({ chats: before });
		throw error;
	}
}

/** Back in the sidebar; its project comes back with it when that was archived too. */
export async function restore(item: ArchivedItem) {
	const { kind, id, projectId } = item;
	await call("restoreArchived", { kind, id, projectId });
	await refresh();
}

/** Throws only when no project's list could be read; otherwise shows the rest. */
export async function readOpenPulls() {
	const listed = get().projects.filter(
		(project) => project.installationId && project.repositoryId,
	);
	const lists = await Promise.allSettled(
		listed.map(async (project) => {
			const answer = await getJson<{ pullRequests: RepositoryPullRequest[] }>(
				"/api/github/pull-request",
				{
					installationId: project.installationId ?? 0,
					repositoryId: project.repositoryId ?? 0,
					state: "open",
				},
			);
			return [project.id, answer.pullRequests] as const;
		}),
	);
	const read = lists.flatMap((list) =>
		list.status === "fulfilled" ? [list.value] : [],
	);
	const failed = lists.find((list) => list.status === "rejected");
	if (failed && !read.length) throw failed.reason;
	// A project that failed keeps what it last showed.
	set(({ openPulls }) => ({
		openPulls: { ...openPulls, ...Object.fromEntries(read) },
		pullsLoaded: true,
	}));
}
