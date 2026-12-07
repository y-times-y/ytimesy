import type { QueryClient } from "@tanstack/react-query";
import { hubTopic } from "#/domain/user-hub";
import type {
	createUserHubStore,
	HubChange,
	HubDelivery,
} from "./user-hub-store";

/**
 * A visible tab re-reads the project and chat lists this often. No hub signal
 * covers every change to them (new project or thread, rename, needs you), so
 * this is the catch-all. Slow on purpose (Durable Object cost cap): the reads
 * are plain requests, hidden tabs do not run them (refetchIntervalInBackground
 * is off), and a tab coming back reads on focus.
 */
export const SIDEBAR_REVALIDATE_MS = 60_000;

/**
 * While the user hub pushes every project and chat list change (created,
 * renamed, archived, settled...), the catch-all only covers what a push missed
 * (a skipped event version already resyncs), so it is rare: 5x fewer reads of
 * the project list, every project's chat list and the setup status.
 */
export const SIDEBAR_REVALIDATE_PUSHED_MS = 300_000;

export function sidebarRevalidateInterval(delivery: HubDelivery) {
	return delivery === "push"
		? SIDEBAR_REVALIDATE_PUSHED_MS
		: SIDEBAR_REVALIDATE_MS;
}

/**
 * The query keys a hub change makes stale: exactly the lists it names. A
 * resync (reconnect or a skipped version) reads them all. The open chat
 * reads itself over its own socket (the Overview shares the chat lists' keys) and the turn topics (chat:<id>).
 */
export function listQueryKeysToInvalidate(
	change: HubChange,
): readonly (readonly string[])[] {
	if (change.kind === "resync") return [["projects"], ["agent-sessions"]];
	const keys: (readonly string[])[] = [];
	const sessionsPrefix = `${hubTopic.sessionsAny}:`;
	for (const topic of change.topics) {
		if (topic === hubTopic.projects) keys.push(["projects"]);
		else if (topic === hubTopic.sessionsAny) keys.push(["agent-sessions"]);
		else if (topic.startsWith(sessionsPrefix))
			keys.push(["agent-sessions", topic.slice(sessionsPrefix.length)]);
	}
	return keys;
}

/** After a project is added, its row and its chats (the Super agent) are read again. */
export async function refreshAfterProjectAdded(client: QueryClient) {
	await Promise.all([
		client.invalidateQueries({ queryKey: ["projects"] }),
		client.invalidateQueries({ queryKey: ["agent-sessions"] }),
	]);
}

/** Makes the lists a pushed change names stale: the one place the page applies hub list events. */
export function followListChanges(
	store: Pick<ReturnType<typeof createUserHubStore>, "watch">,
	client: QueryClient,
) {
	return store.watch((change) => {
		for (const queryKey of listQueryKeysToInvalidate(change))
			void client.invalidateQueries({ queryKey: [...queryKey] });
	});
}

/**
 * Whether a hub change means the open chat's view may have missed something
 * unheard: a resync, or (a chat on a computer) the computer's notice that the
 * chat changed there (hubTopic.local: a chat id, no content).
 */
export function openChatReadOn(change: HubChange, openChatId?: string | null) {
	if (change.kind === "resync") return true;
	return Boolean(openChatId && change.topics.has(hubTopic.local(openChatId)));
}
