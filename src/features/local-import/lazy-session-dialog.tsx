import { lazy, Suspense } from "react";
import type { PreparedImportView } from "#/domain/agent-sessions-view";
import type { LocalAgent } from "#/domain/local-import-view";

const Dialog = lazy(() =>
	import("./continue-agent-session-dialog").then((module) => ({
		default: module.ContinueAgentSessionDialog,
	})),
);

/**
 * The one "Continue a session" dialog, loaded when first opened. The composer,
 * the setup step and Settings all open it here, so none of them carries it in
 * its own chunk.
 */
export function LazySessionDialog(props: {
	readonly onOpenChange: (open: boolean) => void;
	readonly currentFolder?: string | null;
	readonly allowedFolders: readonly string[];
	/** Only this agent's sessions (Settings > Coding sessions > Browse). */
	readonly agent?: LocalAgent;
	readonly onReady: (prepared: PreparedImportView) => void;
}) {
	return (
		<Suspense fallback={null}>
			<Dialog open {...props} />
		</Suspense>
	);
}
