/**
 * What other devices of the person hold live on this computer: a terminal
 * (terminal/remote-terminals.ts) and control of the built-in browser
 * (browser/remote-browser.ts). The app shows them in a banner with one Stop;
 * a browser that is revoked, or loses the scope a session needs, loses that
 * session at once. Main process.
 */
import type { RemoteScope } from "../../../../src/domain/remote-channel.ts";
import type { RemoteAccessChange } from "./read-approvals.ts";

export type RemoteSessionKind = "terminal" | "browser";

export type RemoteSession = {
	readonly kind: RemoteSessionKind;
	readonly viewerId: string;
	readonly label: string;
	readonly chatId: string;
};

/** One kind of live session (its own list and ends). */
export type RemoteSessionSource = {
	live(): readonly {
		readonly viewerId: string;
		readonly label: string;
		readonly chatId: string;
	}[];
	closeViewer(viewerId: string): number;
	closeAll(): void;
	onChange(listener: () => void): () => void;
};

/** The scope each kind of session needs. */
const SCOPE: Record<RemoteSessionKind, RemoteScope> = {
	terminal: "terminal",
	browser: "browser",
};

export function createRemoteSessions(
	sources: Partial<Record<RemoteSessionKind, RemoteSessionSource>>,
) {
	const entries = Object.entries(sources) as [
		RemoteSessionKind,
		RemoteSessionSource,
	][];
	return {
		live(): RemoteSession[] {
			return entries.flatMap(([kind, source]) =>
				source.live().map((session) => ({
					kind,
					viewerId: session.viewerId,
					label: session.label,
					chatId: session.chatId,
				})),
			);
		},
		/** A browser was revoked or its scopes changed on this computer. */
		accessChanged(change: RemoteAccessChange) {
			for (const [kind, source] of entries)
				if (change.kind === "revoked" || !change.scopes.includes(SCOPE[kind]))
					source.closeViewer(change.viewerId);
		},
		/** The person pressed Stop in the app's banner. */
		stopAll() {
			for (const [, source] of entries) source.closeAll();
		},
		onChange(listener: () => void) {
			const offs = entries.map(([, source]) => source.onChange(listener));
			return () => {
				for (const off of offs) off();
			};
		},
	};
}

export type RemoteSessions = ReturnType<typeof createRemoteSessions>;
