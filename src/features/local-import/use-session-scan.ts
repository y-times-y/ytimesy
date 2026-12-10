import type { QueryClient } from "@tanstack/react-query";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SessionScan } from "#/domain/agent-session-counts";
import { desktopBridge } from "#/domain/desktop-bridge";
import { useLocalFirstActive } from "#/domain/local-first-active";
import { useHydrated } from "../app/first-paint";

/** The one cache of the sessions list: the dialog, the onboarding step and Settings share it. */
export const AGENT_SESSIONS_KEY = ["agent-sessions"] as const;

/** The last answer stays this long: the dialog paints it at once and reads again behind it. */
export const AGENT_SESSIONS_KEEP_MS = 30 * 60_000;

export function agentSessionsQuery(enabled: boolean) {
	return {
		queryKey: AGENT_SESSIONS_KEY,
		enabled,
		staleTime: 20_000,
		gcTime: AGENT_SESSIONS_KEEP_MS,
		retry: false,
		queryFn: () => {
			const list = desktopBridge()?.local?.agentSessions?.list;
			if (!list) throw new Error("This app version cannot list sessions.");
			return list();
		},
	};
}

/** Reads the machine again (the app's brief cache skipped) and puts the answer in the shared cache. */
export async function refreshSessions(queryClient: QueryClient) {
	const list = desktopBridge()?.local?.agentSessions?.list;
	if (!list) return;
	try {
		queryClient.setQueryData(AGENT_SESSIONS_KEY, await list({ refresh: true }));
	} catch {
		await queryClient.invalidateQueries({ queryKey: AGENT_SESSIONS_KEY });
	}
}

/** The folders this computer lets chats work in, from the app itself (never the server). */
export function useAllowedFolders(enabled: boolean): readonly string[] {
	const folders = useQuery({
		queryKey: ["local-allowed-folders"],
		enabled,
		staleTime: 20_000,
		retry: false,
		queryFn: async () =>
			(await desktopBridge()?.local?.status())?.folders ?? [],
	});
	return folders.data ?? [];
}

/**
 * Reads the coding-agent sessions on this computer in the background and says
 * what it found. All local: the app's bridge answers this page and nobody
 * else. `supported` is false in a browser and in an older app.
 */
export function useSessionScan(options: { enabled?: boolean } = {}): {
	supported: boolean;
	scan: SessionScan;
	refetch: () => void;
	fetching: boolean;
} {
	const queryClient = useQueryClient();
	const hydrated = useHydrated();
	const supported = hydrated && Boolean(desktopBridge()?.local?.agentSessions);
	const active = useLocalFirstActive();
	const query = useQuery(
		agentSessionsQuery(supported && active && options.enabled !== false),
	);
	const scan: SessionScan = !active
		? { kind: "off" }
		: query.data
			? { kind: "ready", answer: query.data }
			: query.isError
				? { kind: "error" }
				: { kind: "scanning" };
	return {
		supported,
		scan,
		refetch: () => void refreshSessions(queryClient),
		fetching: query.isFetching,
	};
}
