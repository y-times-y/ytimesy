import {
	type WorkspaceEnvironmentState,
	workspaceEnvironmentIsReady,
} from "./project-workspace";

export const WORKSPACE_PTY_SLUG = "main";

type TerminalClientControl = {
	readonly type: "resize";
	readonly cols: number;
	readonly rows: number;
};

export function clampPtySize(cols: number, rows: number) {
	return {
		cols: Math.min(300, Math.max(20, Math.floor(cols) || 80)),
		rows: Math.min(100, Math.max(8, Math.floor(rows) || 24)),
	};
}

export function parseTerminalClientMessage(
	value: string,
): TerminalClientControl | null {
	try {
		const parsed = JSON.parse(value) as { type?: unknown };
		if (parsed.type !== "resize") return null;
		const cols = Number((parsed as { cols?: unknown }).cols);
		const rows = Number((parsed as { rows?: unknown }).rows);
		if (!Number.isFinite(cols) || !Number.isFinite(rows)) return null;
		return { type: "resize", ...clampPtySize(cols, rows) };
	} catch {
		return null;
	}
}

/**
 * A chat with its own machine opens a terminal whatever the project's
 * environment is doing (a chat started during setup boots without it).
 */
export function terminalConnectBlockedReason(
	workspace: WorkspaceEnvironmentState | null,
	sessionProviderRef: string | null = null,
) {
	if (workspaceEnvironmentIsReady(workspace)) return null;
	if (!workspace) return "Prepare a workspace before opening the terminal.";
	if (sessionProviderRef) return null;
	if (workspace.status === "failed")
		return (
			workspace.errorMessage ??
			"Workspace preparation failed. Retry, then open the terminal."
		);
	return "Wait for workspace preparation to finish before opening the terminal.";
}

export function terminalSessionBlockedReason(
	sessionProviderRef: string | null,
) {
	if (sessionProviderRef) return null;
	return "Connect an agent before opening the terminal.";
}

export function terminalInspectorShouldAttach(input: {
	readonly tabActive: boolean;
	readonly projectId?: string;
	readonly sessionId?: string;
}) {
	return Boolean(input.tabActive && input.projectId && input.sessionId);
}

export function terminalInspectorPrompt(input: {
	readonly projectId?: string;
	readonly sessionId?: string;
}) {
	if (!input.projectId) {
		return {
			title: "No terminal connected.",
			description: "Select a project to use the terminal.",
		};
	}
	if (!input.sessionId) {
		return {
			title: "No terminal connected.",
			description: "Connect an agent before opening the terminal.",
		};
	}
	return {
		title: "Starting terminal…",
		description: "Opening this chat's workspace.",
	};
}

/** How long the terminal socket may take to open before the panel says so. */
export const TERMINAL_SOCKET_OPEN_TIMEOUT_MS = 15_000;

/** What the terminal panel shows once its socket closes without an error message. */
export function terminalClosedMessage(input: {
	readonly reason?: string;
	readonly wasClean: boolean;
}) {
	const reason = input.reason?.trim();
	if (reason) return reason;
	return input.wasClean ? "Terminal closed." : "Terminal disconnected.";
}

const WORKSPACE_GUEST_HOSTNAME = "ytimesy";

function workspaceGuestPrompt() {
	return "\\u@ytimesy:\\w\\$ ";
}

function workspaceGuestIdentityCommand() {
	return [
		`hostname ${WORKSPACE_GUEST_HOSTNAME} 2>/dev/null || true`,
		`export HOSTNAME=${WORKSPACE_GUEST_HOSTNAME}`,
		`export PS1='${workspaceGuestPrompt()}'`,
	].join("; ");
}

/** The terminal's shell process; its presence on the VM means a terminal is open. */
export const WORKSPACE_PTY_SHELL_ARGS = ["--noprofile", "--norc"] as const;

export function workspacePtyCommand(directory: string) {
	return `${workspaceGuestIdentityCommand()}; cd ${shellSingleQuote(directory)} && exec bash ${WORKSPACE_PTY_SHELL_ARGS.join(" ")}`;
}

/**
 * The same shell on an EC2 workspace host, whose checkout is /workspace: the
 * repository directory when the turn made one there, otherwise /workspace.
 */
export function ec2WorkspacePtyCommand(directory: string) {
	return `${workspaceGuestIdentityCommand()}; cd ${shellSingleQuote(directory)} 2>/dev/null || cd /workspace; exec bash ${WORKSPACE_PTY_SHELL_ARGS.join(" ")}`;
}

function shellSingleQuote(value: string) {
	return `'${value.replaceAll("'", `'\\''`)}'`;
}
