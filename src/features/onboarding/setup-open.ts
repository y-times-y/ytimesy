import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import type { FirstRunState } from "#/domain/first-run";
import type { RepositoryChoice } from "#/domain/projects";
import { setupProgress } from "#/domain/setup-steps";
import { authClient } from "../auth/client";
import { requestJson } from "../projects/api";
import { readSetupPrefs } from "./setup-prefs";
import { getSetupState } from "./setup-state.fn";

/**
 * Whether a new account still lacks GitHub or a model (or that is not known
 * yet). Other prompts wait on it, so nobody is asked for several things at once.
 */
export function useSetupOpen(): boolean {
	const session = authClient.useSession();
	const userId = session.data?.user.id;
	const readState = useServerFn(getSetupState);
	const state = useQuery({
		queryKey: ["setup-state", userId],
		queryFn: () => readState(),
		enabled: Boolean(userId),
		staleTime: 15_000,
	});
	const repositories = useQuery({
		queryKey: ["github", "repositories"],
		queryFn: () =>
			requestJson<{
				repositories: RepositoryChoice[];
				installationUrl: string;
			}>("/api/github/repositories"),
		retry: false,
		refetchOnWindowFocus: true,
		enabled: Boolean(userId),
	});
	const [sessionsSkipped, setSessionsSkipped] = useState<boolean | null>(null);
	useEffect(() => {
		if (userId)
			setSessionsSkipped(
				readSetupPrefs(window.localStorage, userId).sessionsSkipped,
			);
	}, [userId]);
	if (!userId) return false;
	if (sessionsSkipped === null || !state.data || repositories.isPending)
		return true;
	const data: FirstRunState = state.data;
	return !setupProgress({
		state: data,
		repositoryCount: repositories.data
			? repositories.data.repositories.length
			: repositories.isError && data.githubConnected
				? 1
				: null,
		sessionsSkipped,
	}).complete;
}
