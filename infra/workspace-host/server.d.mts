import type { Server } from "node:http";
import type { Duplex, Readable } from "node:stream";

/** What a PTY opened by the workspaces object looks like to the server. */
export type HostPty = {
	readonly output: Readable;
	readonly exited: Promise<number | null>;
	write(bytes: Uint8Array): void;
	resize(cols: number, rows: number): Promise<void>;
	close(): Promise<void>;
};

/** The workspaces object the server drives (createWorkspaces or a test double; only the members a test uses). */
export type HostWorkspaces = {
	describe?(id: string): Promise<unknown>;
	resume?(id: string): Promise<unknown>;
	openPty?(
		id: string,
		request: { session: string; cols: number; rows: number; cwd: string; command: string },
	): Promise<HostPty>;
	connectPort?(id: string, port: number): Promise<Duplex>;
	[member: string]: unknown;
};

export const VERSION: string;
export function createWorkspaceHostServer(input: {
	publicKey: string;
	workspaces: HostWorkspaces;
	now?: () => number;
	log?: { error(message: string): void };
}): Server;
export function parseInteractiveRoute(
	target: string,
): { kind: "pty"; id: string } | { kind: "http"; id: string; port: number; path: string } | null;
