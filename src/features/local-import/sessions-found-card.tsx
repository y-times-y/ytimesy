import "./sessions-found-card.css";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { countLabel, foundAgents } from "#/domain/agent-session-counts";
import { desktopBridge } from "#/domain/desktop-bridge";
import { LOCAL_AGENT_NAMES } from "#/domain/local-import-view";
import {
	IMPORT_DETAIL,
	importCardView,
	progressPercent,
} from "#/domain/session-import-view";
import { useHydrated } from "../app/first-paint";
import { authClient } from "../auth/client";
import {
	readSetupPrefs,
	type SetupPrefs,
	writeSetupPrefs,
} from "../onboarding/setup-prefs";
import { LocalAgentMark } from "./local-agent-mark";
import { useSessionImport } from "./use-session-import";
import { useSessionScan } from "./use-session-scan";

/**
 * In the desktop app's sidebar: the coding sessions found on this computer
 * and one button that brings them in. It asks for nothing and blocks nothing;
 * once used or closed it is gone (Settings > Coding sessions has the same).
 */
export function SessionsFoundCard() {
	// Only the desktop app can list them; the server and a browser draw nothing.
	return useHydrated() && desktopBridge()?.local?.agentSessions ? (
		<FoundSessions />
	) : null;
}

function FoundSessions() {
	const userId = authClient.useSession().data?.user.id;
	const [prefs, setPrefs] = useState<SetupPrefs | null>(null);
	useEffect(() => {
		if (userId) setPrefs(readSetupPrefs(window.localStorage, userId));
	}, [userId]);
	const settled =
		!prefs || prefs.sessionsSkipped || prefs.sessionsImported === true;
	const { supported, scan } = useSessionScan({ enabled: !settled });
	const bulk = useSessionImport(supported && !settled, scan.kind);
	const { status } = bulk;
	const finished = status.phase === "idle" && status.imported > 0;
	const update = (change: Partial<SetupPrefs>) => {
		if (!userId || !prefs) return;
		const next = { ...prefs, ...change };
		setPrefs(next);
		writeSetupPrefs(window.localStorage, userId, next);
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: an import that finished settles the card, once.
	useEffect(() => {
		if (finished && !settled) update({ sessionsImported: true });
	}, [finished, settled]);
	if (settled || !supported || scan.kind !== "ready") return null;
	const agents = foundAgents(scan.answer);
	if (agents.length === 0) return null;
	const view = importCardView(scan, status);
	if (view.kind === "importing")
		return (
			<section className="sessions-found" aria-label="Bringing your chats in">
				<p role="status">{view.line}</p>
				<span
					className="sessions-found-bar"
					role="progressbar"
					aria-label="Import progress"
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={progressPercent(status)}
				>
					<span style={{ width: `${progressPercent(status)}%` }} />
				</span>
			</section>
		);
	const total = scan.answer.sessions.length;
	return (
		<section className="sessions-found" aria-label="Chats on this computer">
			<div className="sessions-found-marks" aria-hidden="true">
				{agents.slice(0, 5).map(({ agent }) => (
					<LocalAgentMark key={agent} agent={agent} size={18} />
				))}
			</div>
			<button
				type="button"
				className="sessions-found-close"
				aria-label="Not now"
				title="Not now. They stay in Settings, Coding sessions."
				onClick={() => update({ sessionsSkipped: true })}
			>
				<X size={13} aria-hidden="true" />
			</button>
			<p>
				<strong>
					{countLabel(total, scan.answer)} {total === 1 ? "chat" : "chats"} on
					this computer
				</strong>
				<span>
					{agents
						.slice(0, 3)
						.map(({ agent }) => LOCAL_AGENT_NAMES[agent])
						.join(", ")}
				</span>
			</p>
			<button
				type="button"
				className="sessions-found-bring"
				title={IMPORT_DETAIL}
				onClick={bulk.start}
			>
				{total === 1 ? "Bring it in" : "Bring them in"}
			</button>
		</section>
	);
}
