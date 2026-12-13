import "./local-devices.css";
import { MonitorSmartphone } from "lucide-react";
import { useEffect, useState } from "react";
import type { RemoteLiveSession } from "#/domain/desktop-bridge";
import { useDesktopBridge } from "#/features/app/first-paint";

const KIND_LABEL: Record<RemoteLiveSession["kind"], string> = {
	terminal: "Terminal",
	browser: "Control browser",
};

/** What each browser holds here, for the tooltip. */
function held(sessions: readonly RemoteLiveSession[]) {
	const byBrowser = new Map<string, { label: string; kinds: Set<string> }>();
	for (const session of sessions) {
		const entry = byBrowser.get(session.viewerId) ?? {
			label: session.label || "A browser",
			kinds: new Set<string>(),
		};
		entry.kinds.add(KIND_LABEL[session.kind]);
		byBrowser.set(session.viewerId, entry);
	}
	return [...byBrowser.values()];
}

/** The line itself: who, what in the tooltip, and Stop. */
export function RemoteSessionsLine({
	sessions,
	onStop,
	stopping = false,
}: {
	sessions: readonly RemoteLiveSession[];
	onStop: () => void;
	stopping?: boolean;
}) {
	if (!sessions.length) return null;
	const browsers = held(sessions);
	const only = browsers.length === 1 ? browsers[0] : null;
	const title = only
		? [...only.kinds].join(", ")
		: browsers
				.map((entry) => `${entry.label}: ${[...entry.kinds].join(", ")}`)
				.join("\n");
	return (
		<div className="remote-sessions-banner" role="status">
			<MonitorSmartphone size={14} aria-hidden />
			<span title={title}>
				{only
					? `${only.label} is using this computer`
					: `${browsers.length} browsers are using this computer`}
			</span>
			<button
				type="button"
				className="remote-sessions-stop"
				disabled={stopping}
				onClick={onStop}
			>
				Stop
			</button>
		</div>
	);
}

/**
 * The app's banner while another device holds a terminal or control of the
 * built-in browser on this computer; Stop ends them all at once. Only in the
 * app (after hydration: the server has no bridge).
 */
export function RemoteSessionsBanner() {
	const access = useDesktopBridge()?.remoteAccess;
	const [sessions, setSessions] = useState<readonly RemoteLiveSession[]>([]);
	const [stopping, setStopping] = useState(false);
	useEffect(() => {
		if (!access?.sessions) return;
		let live = true;
		const read = () =>
			void access
				.sessions?.()
				.then((next) => {
					if (live) setSessions(next);
				})
				.catch(() => undefined);
		read();
		const off = access.onSessions?.(read);
		return () => {
			live = false;
			off?.();
		};
	}, [access]);
	return (
		<RemoteSessionsLine
			sessions={sessions}
			stopping={stopping}
			onStop={() => {
				if (!access?.stopSessions) return;
				setStopping(true);
				void access
					.stopSessions()
					.then(setSessions)
					.catch(() => undefined)
					.finally(() => setStopping(false));
			}}
		/>
	);
}
