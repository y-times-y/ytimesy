import { desktopBridge } from "#/domain/desktop-bridge";
import {
	type DiagnosticChatKind,
	type DiagnosticUiAction,
	type RendererReport,
	rendererErrorReport,
} from "#/domain/renderer-report";

/**
 * The page's side of renderer diagnostics (docs/diagnostics.md): caught render
 * errors, window `error` and `unhandledrejection` events, and a blank chat go
 * to the desktop app, which scrubs them, keeps them in its local log and sends
 * them only while the person's sharing choice is on. In a browser, and in an
 * app without the bridge method, nothing is reported.
 *
 * What leaves the page: an error class, the stack's frame lines, the path, a
 * chat kind and the last action's name. Never a message, chat text or an id
 * (the app reduces the path to a route name).
 */

let lastAction: DiagnosticUiAction = "none";

/** The last thing the person did in the chat view, by name: read when a problem is reported. */
export function noteUiAction(action: DiagnosticUiAction) {
	lastAction = action;
}
export function lastUiAction(): DiagnosticUiAction {
	return lastAction;
}

/** The same problem is reported once per page load, and a page reports at most this many. */
const MAX_REPORTS = 20;
const reported = new Set<string>();

function send(report: RendererReport) {
	try {
		const bridge = desktopBridge()?.diagnostics;
		if (!bridge) return false;
		const key = `${report.type}|${report.errorClass ?? ""}|${(report.stack ?? "").split("\n")[0] ?? ""}|${report.chatKind ?? ""}|${report.action ?? ""}`;
		if (reported.has(key) || reported.size >= MAX_REPORTS) return false;
		reported.add(key);
		bridge.report(report);
		return true;
	} catch {
		// Reporting never breaks the page.
		return false;
	}
}

const path = () =>
	typeof window === "undefined" ? undefined : window.location.pathname;

/** A thrown value the page caught (an error boundary, a window event). */
export function reportRendererError(error: unknown) {
	return send(rendererErrorReport(error, path(), lastAction));
}

/** A send the app refused: its cause by name (FolderSendNoModelsError), never the message. */
export function reportRefusedSend(cause: string) {
	const route = path();
	return send({
		type: "error",
		errorClass: cause,
		action: "send",
		...(route ? { route } : {}),
	});
}

/** A chat is selected and neither its transcript nor its composer shows. */
export function reportBlankChat(chatKind: DiagnosticChatKind) {
	const route = path();
	return send({
		type: "chat-blank",
		chatKind,
		action: lastAction,
		...(route ? { route } : {}),
	});
}

let started = false;
/** Window errors and unhandled rejections, once per page. Returns the undo (tests). */
export function startRendererDiagnostics() {
	if (started || typeof window === "undefined") return () => {};
	started = true;
	const onError = (event: ErrorEvent) => {
		// A failed image or script load is an event with no error: not a fault of ours.
		if (event.error !== undefined && event.error !== null)
			reportRendererError(event.error);
	};
	const onRejection = (event: PromiseRejectionEvent) => {
		reportRendererError(event.reason);
	};
	window.addEventListener("error", onError);
	window.addEventListener("unhandledrejection", onRejection);
	return () => {
		started = false;
		window.removeEventListener("error", onError);
		window.removeEventListener("unhandledrejection", onRejection);
	};
}

/** Where a chat lives, from this computer's own list entry (none: the server's chat). */
export function chatKindOf(
	entry:
		| {
				readonly imported?: unknown;
				readonly localOnly?: boolean;
				readonly folder?: string | null;
				readonly projectId?: string | null;
				readonly movedToCloud?: boolean;
		  }
		| null
		| undefined,
): DiagnosticChatKind {
	if (!entry || entry.movedToCloud) return "cloud";
	if (entry.imported) return "imported";
	if (entry.localOnly || (entry.folder && !entry.projectId))
		return "local-only";
	return "local-first";
}

/** Tests only. */
export function resetRendererDiagnostics() {
	lastAction = "none";
	reported.clear();
	started = false;
}
