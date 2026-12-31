import { listSidebarAgentSessions } from "../adapters/agent-sessions";
import { projectYSquaredSet, type YSquaredSet } from "./y-squared-places";

type Sessions = Awaited<ReturnType<typeof listSidebarAgentSessions>>;

const liveDeps = {
	list: (...args: Parameters<typeof listSidebarAgentSessions>) =>
		listSidebarAgentSessions(...args),
	ySquaredSet: (...args: Parameters<typeof projectYSquaredSet>) =>
		projectYSquaredSet(...args),
};

/**
 * A project's threads for the sidebar and which of them are its Super agents.
 * Both reads start together. Finding the Super agents may also make one: a
 * list read before that misses its row, so it is read again.
 */
export async function sidebarChatList(
	userId: string,
	projectId: string,
	context: { readonly desktop: boolean; readonly localOnly: boolean },
	deps: {
		list: (userId: string, projectId: string) => Promise<Sessions>;
		ySquaredSet: (
			userId: string,
			projectId: string,
			context: { readonly desktop: boolean; readonly localOnly: boolean },
		) => Promise<YSquaredSet>;
	} = liveDeps,
): Promise<{ sessions: Sessions; ySquaredIds: readonly string[] }> {
	const [early, ySquared] = await Promise.all([
		deps.list(userId, projectId).catch((error: unknown) => {
			// Read again below, once: that failure is the caller's.
			console.error("agent_sessions.early_list_failed", error);
			return null;
		}),
		deps
			.ySquaredSet(userId, projectId, context)
			.catch((error: unknown): null => {
				console.error("y_squared.ensure_failed", error);
				return null;
			}),
	]);
	const ySquaredIds = ySquared?.ids ?? [];
	const listed = new Set(early?.map((session) => session.id));
	const sessions =
		early && ySquaredIds.every((id) => listed.has(id))
			? early
			: await deps.list(userId, projectId);
	return { sessions, ySquaredIds };
}
