/**
 * Settings' calls for the browsers allowed to use this computer (scopes, last
 * use, Revoke). Like every bridge call, each one is answered only for the
 * app's own page (`fromApp`): a browser elsewhere, a page of the built-in
 * browser or an agent never reaches these, so nothing but a person's click
 * here grants a scope.
 */
import type { IpcMainInvokeEvent } from "electron";
import {
	REMOTE_SCOPES,
	type RemoteScope,
} from "../../../../src/domain/remote-channel.ts";
import { CHANNELS } from "../channels.ts";
import type { RemoteBrowser } from "./read-approvals.ts";
import type { RemoteSessions } from "./remote-sessions.ts";

export type RemoteAccessControl = {
	list(): readonly RemoteBrowser[];
	setScope(viewerId: string, scope: RemoteScope, on: boolean): boolean;
	revoke(viewerId: string): void;
};

const VIEWER_ID = /^[A-Za-z0-9_-]{8,48}$/;

function viewerIdOf(value: unknown) {
	const id = (value as { id?: unknown } | null)?.id;
	if (typeof id !== "string" || !VIEWER_ID.test(id))
		throw new Error("Invalid browser.");
	return id;
}

export function registerRemoteAccessIpc(input: {
	ipc: {
		handle(
			channel: string,
			listener: (event: IpcMainInvokeEvent, value: unknown) => unknown,
		): void;
	};
	fromApp: (event: IpcMainInvokeEvent) => void;
	/** The local chats' approvals, once they run (none before). */
	access: () => RemoteAccessControl | null;
	/** What other devices hold live here, for the banner with Stop. */
	sessions?: Pick<RemoteSessions, "live" | "stopAll">;
}) {
	const { ipc, fromApp, access, sessions } = input;
	ipc.handle(CHANNELS.remoteSessionsList, (event) => {
		fromApp(event);
		return sessions?.live() ?? [];
	});
	ipc.handle(CHANNELS.remoteSessionsStop, (event) => {
		fromApp(event);
		sessions?.stopAll();
		return sessions?.live() ?? [];
	});
	const list = () => access()?.list() ?? [];
	ipc.handle(CHANNELS.remoteAccessList, (event) => {
		fromApp(event);
		return list();
	});
	ipc.handle(CHANNELS.remoteAccessSetScope, (event, value) => {
		fromApp(event);
		const id = viewerIdOf(value);
		const { scope, on } = (value ?? {}) as { scope?: unknown; on?: unknown };
		if (!(REMOTE_SCOPES as readonly unknown[]).includes(scope))
			throw new Error("Invalid scope.");
		if (typeof on !== "boolean") throw new Error("Invalid choice.");
		access()?.setScope(id, scope as RemoteScope, on);
		return list();
	});
	ipc.handle(CHANNELS.remoteAccessRevoke, (event, value) => {
		fromApp(event);
		access()?.revoke(viewerIdOf(value));
		return list();
	});
}
