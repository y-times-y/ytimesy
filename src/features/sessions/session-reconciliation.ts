import { queryOptions } from "@tanstack/react-query";
import type { AgentProviderId } from "#/domain/agent-provider";
import type { PublicCodexSession } from "#/server/services/codex-workspace-session";
import { readSession } from "./session-source";

type SessionReadSelection = {
	projectId: string;
	sessionId: string;
	harnessId: AgentProviderId;
};

/** Why a live read of a computer's chat can fail and pass a moment later (READ_ERRORS, and the door's own "unavailable"). */
const PASSING_READ_FAILURES = new Set([
	"unavailable",
	"slow-computer",
	"idle",
	"device-disconnected",
	"rate-limited",
	"busy",
	"internal",
]);
const PASSING_READ_RETRIES = 5;

export function sessionReconciliationQuery(
	selection: SessionReadSelection,
	epoch: number,
	read: (selection: SessionReadSelection) => Promise<PublicCodexSession> = (
		data,
	) => readSession({ data }),
) {
	return queryOptions({
		queryKey: [
			"session-reconciliation",
			selection.projectId,
			selection.sessionId,
			selection.harnessId,
			epoch,
		],
		queryFn: async ({ signal }) => {
			const view = await read(selection);
			signal.throwIfAborted();
			return { epoch, view };
		},
		// Nothing else reads an idle computer's chat again by itself.
		retry: (failures, error) =>
			failures < PASSING_READ_RETRIES &&
			PASSING_READ_FAILURES.has(
				String((error as { code?: unknown } | null)?.code),
			),
		refetchOnWindowFocus: false,
	});
}
