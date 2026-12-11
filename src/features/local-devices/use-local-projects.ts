import { useQuery } from "@tanstack/react-query";
import { desktopBridge } from "#/domain/desktop-bridge";
import type { LocalProjectEntry } from "#/domain/local-chat-reads";
import { useLocalOnlyActive } from "#/domain/local-first-active";
import { projectsWithSuperAgents } from "#/domain/local-projects";

export const LOCAL_PROJECTS_KEY = ["local-projects"] as const;

const NONE: readonly LocalProjectEntry[] = [];

/**
 * The projects of this computer (local-only mode): the app's own store holds
 * them, the server none. Empty in a browser, in an older app and while the
 * mode is off, so a page without the mode lists exactly what it listed before.
 */
export function useLocalProjects(): readonly LocalProjectEntry[] {
	const localOnly = useLocalOnlyActive();
	const query = useQuery({
		queryKey: LOCAL_PROJECTS_KEY,
		queryFn: async () => projectsWithSuperAgents(desktopBridge()?.chats),
		enabled: localOnly,
		// The page changes this list itself (it invalidates the key); nothing else does.
		staleTime: Number.POSITIVE_INFINITY,
	});
	return localOnly ? (query.data ?? NONE) : NONE;
}
