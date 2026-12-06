import { useCallback, useEffect, useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	IDLE_IMPORT,
	type SessionImportStatus,
} from "#/domain/session-import-view";

/**
 * The bulk import's status from the desktop app (counts and states only), kept
 * live by the app's progress pushes, with start and cancel. `enabled` is false
 * where there is nothing to import into (a browser, local storage off).
 */
export function useSessionImport(enabled: boolean, refreshKey?: unknown) {
	const [status, setStatus] = useState<SessionImportStatus>(IDLE_IMPORT);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new scan (refreshKey) re-reads the counts.
	useEffect(() => {
		const sessions = desktopBridge()?.local?.agentSessions;
		if (!enabled || !sessions?.importStatus) return;
		let live = true;
		void sessions
			.importStatus()
			.then((next) => live && setStatus(next))
			.catch(() => undefined);
		const stop = sessions.onImportProgress?.((next) => {
			if (live) setStatus(next);
		});
		return () => {
			live = false;
			stop?.();
		};
	}, [enabled, refreshKey]);
	const start = useCallback(() => {
		void desktopBridge()
			?.local?.agentSessions?.importStart?.()
			.then(setStatus)
			.catch(() => undefined);
	}, []);
	const cancel = useCallback(() => {
		void desktopBridge()
			?.local?.agentSessions?.importCancel?.()
			.then(setStatus)
			.catch(() => undefined);
	}, []);
	return { status, start, cancel };
}
