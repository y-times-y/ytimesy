import {
	countLabel,
	foundAgents,
	type SessionScan,
} from "./agent-session-counts";
import { AGENT_SESSIONS_LISTED } from "./agent-sessions-view";
import type { LocalAgent } from "./local-import-view";

/**
 * The bulk import of coding-agent sessions, as the page sees it: a job the
 * desktop app runs in the background (newest session first, one at a time) that
 * copies each session's history into the local chat store. Counts and states
 * only; nothing here is content and none of it goes to the server.
 */
export type SessionImportStatus = {
	readonly phase: "idle" | "running" | "cancelled";
	/** Sessions in the list (the newest 300 at most). */
	readonly total: number;
	/** Listed sessions already in the store as chats. */
	readonly imported: number;
	/** Listed sessions not in the store yet. */
	readonly pending: number;
	/** This run: sessions handled so far, and sessions it will handle. */
	readonly done: number;
	readonly runTotal: number;
	/** This run: sessions whose original could not be read (the chat stays listed and says so). */
	readonly failed: number;
	/** Listed sessions whose history is not in yet (still being read from the original file). */
	readonly loading: number;
};

export const IDLE_IMPORT: SessionImportStatus = {
	phase: "idle",
	total: 0,
	imported: 0,
	pending: 0,
	done: 0,
	runTotal: 0,
	failed: 0,
	loading: 0,
};

/** One agent's line in the card: its name and how many sessions it has ("300+" when cut). */
export type ImportAgentRow = {
	readonly agent: LocalAgent;
	readonly name: string;
	readonly label: string;
};

export type ImportCardView =
	| { readonly kind: "off" }
	| { readonly kind: "scanning" }
	| { readonly kind: "error" }
	| { readonly kind: "none" }
	| {
			readonly kind: "found";
			/** The total row: "128 sessions". */
			readonly heading: string;
			/** One row per agent that has sessions, most first. */
			readonly rows: readonly ImportAgentRow[];
			readonly action: "Import";
	  }
	| {
			readonly kind: "importing";
			readonly line: string;
			readonly rows: readonly ImportAgentRow[];
			readonly failedLine: string | null;
	  }
	| {
			readonly kind: "done";
			readonly heading: string;
			readonly rows: readonly ImportAgentRow[];
			/** Only when sessions appeared since: "Import new (4)". */
			readonly action: string | null;
			readonly failedLine: string | null;
	  };

const sessions = (n: number) => (n === 1 ? "1 session" : `${n} sessions`);

/** "N could not be imported" (the tooltip says they were skipped), or null. */
export function failedLine(failed: number) {
	return failed > 0 ? `${failed} could not be imported` : null;
}

/**
 * One quiet line while it runs: the chats listed so far, then the histories
 * still being read ("Imported 41 of 300", "Loading history 120 of 300").
 */
export function progressLine(status: SessionImportStatus) {
	if (status.done < status.runTotal || status.loading === 0)
		return `Imported ${status.done} of ${status.runTotal}`;
	return `Loading history ${Math.max(0, status.total - status.loading)} of ${status.total}`;
}

/** The bar's fill, 0 to 100: chats listed while the list fills, then histories in. */
export function progressPercent(status: SessionImportStatus) {
	const listing = status.done < status.runTotal || status.loading === 0;
	const [part, whole] = listing
		? [status.done, status.runTotal]
		: [status.total - status.loading, status.total];
	return whole > 0 ? Math.min(100, Math.round((part / whole) * 100)) : 0;
}

/** The agents that have sessions, most first (agents with none are left out). */
export function importAgentRows(scan: SessionScan): ImportAgentRow[] {
	if (scan.kind !== "ready") return [];
	const answer = scan.answer;
	return foundAgents(answer).map((entry) => ({
		agent: entry.agent,
		name: entry.name,
		label: countLabel(entry.count, answer),
	}));
}

/** What the card shows, from the scan of this computer and the import's status. */
export function importCardView(
	scan: SessionScan,
	status: SessionImportStatus,
): ImportCardView {
	if (scan.kind === "off") return { kind: "off" };
	if (status.phase === "running")
		return {
			kind: "importing",
			line: progressLine(status),
			rows: importAgentRows(scan),
			failedLine: failedLine(status.failed),
		};
	if (scan.kind === "scanning") return { kind: "scanning" };
	if (scan.kind === "error") return { kind: "error" };
	const found = foundAgents(scan.answer);
	if (found.length === 0 && status.imported === 0) return { kind: "none" };
	const total = scan.answer.sessions.length;
	const capped = scan.answer.truncated && total >= AGENT_SESSIONS_LISTED;
	if (status.imported > 0)
		return {
			kind: "done",
			heading: `Imported ${sessions(status.imported)}`,
			rows: importAgentRows(scan),
			action: status.pending > 0 ? `Import new (${status.pending})` : null,
			failedLine: failedLine(status.failed),
		};
	return {
		kind: "found",
		heading: `${capped ? `${AGENT_SESSIONS_LISTED}+` : total} ${total === 1 && !capped ? "session" : "sessions"}`,
		rows: importAgentRows(scan),
		action: "Import",
	};
}

/** The modal's title and its one line under it (the off state keeps its own line). */
export const IMPORT_TITLE = "Sessions detected";
export const IMPORT_SUBTITLE =
	"Found on this computer. Importing copies them here; nothing is uploaded.";

/**
 * What Esc does in the modal: Skip where the step can be skipped (setup), a
 * plain close otherwise, and nothing while an import runs (Cancel is the way
 * out, so a stray key never leaves one running unseen).
 */
export function escapeAction(
	kind: ImportCardView["kind"],
	canSkip: boolean,
): "skip" | "close" | "none" {
	if (kind === "importing") return "none";
	return canSkip ? "skip" : "close";
}

/** Where the import's detail lives, for a tooltip. */
export const IMPORT_DETAIL =
	"Copies the history into this app on this computer. Nothing is uploaded. Each history is read from its original file as it loads.";
