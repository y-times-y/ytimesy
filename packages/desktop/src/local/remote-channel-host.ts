/**
 * What the app serves another device of the same person on the web's channel
 * (src/domain/remote-channel.ts) for one chat on this computer: the right
 * panel's Files and Diff, the same ones this app shows. Main process.
 *
 * By the time a call is here it was opened with this computer's key and
 * decided by the browser's scope (device-live-reads.ts, read-approvals.ts).
 * This file holds the path rules, which are the same as the app's own Files
 * plus one: another device opens and saves only what the chat's Files list
 * shows (a file git tracks or would track in the chat's worktree), so an
 * ignored file such as `.env`, anything under `.git`, a link that leaves the
 * worktree and any path that climbs out are never read or written.
 */
import {
	CHANNEL_VERSION,
	type ChannelCall,
	type ChannelMethod,
	type RemoteScope,
} from "../../../../src/domain/remote-channel.ts";
import type { ComputerAnswer } from "../../../../src/server/jobs/device-live-reads.ts";
import {
	chatFileListed,
	listChatFiles,
	readChatChanges,
	readChatFile,
	writeChatFile,
} from "./chat-files.ts";

export type ChannelContext = {
	readonly chatId: string;
	/** The folder this computer picked that the chat works in (null: none yet). */
	readonly folder: string | null;
	readonly viewer: { readonly id: string; readonly label: string };
	readonly signal: AbortSignal;
	/** One line of data to the viewer (a stream). */
	readonly emit: (data: unknown) => Promise<"ok" | "cancelled" | "slow-viewer">;
};

export type RemoteChannelHost = {
	serve(call: ChannelCall, context: ChannelContext): Promise<ComputerAnswer>;
};

const SERVED: readonly ChannelMethod[] = [
	"hello",
	"files.list",
	"files.read",
	"files.write",
	"diff",
];

/** A short reason from chat-files.ts as a code the page words itself (never the text, never a path). */
function codeOf(
	error: unknown,
): Extract<ComputerAnswer, { ok: false }>["code"] {
	const message = error instanceof Error ? error.message : "";
	if (/did not pick that folder/i.test(message)) return "not-found";
	if (/no folder on this computer yet/i.test(message)) return "no-folder";
	if (/too large/i.test(message)) return "too-large";
	if (/could not read that file/i.test(message)) return "not-found";
	return "bad-input";
}

export function createRemoteChannelHost(input: {
	/** Whether this computer picked the folder. */
	readonly allows: (folder: string) => boolean;
	/** What a browser holds here (hello tells the page). */
	readonly scopesOf?: (viewerId: string) => readonly RemoteScope[];
	readonly env?: NodeJS.ProcessEnv;
}): RemoteChannelHost {
	const { allows, env } = input;
	const listed = (folder: string, chatId: string, path: string) =>
		chatFileListed(folder, chatId, path, allows, env);
	return {
		async serve(call, context) {
			if (call.m === "hello")
				return {
					ok: true,
					data: {
						v: CHANNEL_VERSION,
						calls: SERVED,
						scopes: input.scopesOf?.(context.viewer.id) ?? [],
					},
				};
			const { folder, chatId } = context;
			if (!folder) return { ok: false, code: "no-folder" };
			try {
				switch (call.m) {
					case "files.list":
						return {
							ok: true,
							data: await listChatFiles(folder, chatId, allows, env),
						};
					case "files.read":
						if (!(await listed(folder, chatId, call.path)))
							return { ok: false, code: "not-found" };
						return {
							ok: true,
							data: await readChatFile(folder, chatId, call.path, allows, env),
						};
					case "files.write":
						if (!(await listed(folder, chatId, call.path)))
							return { ok: false, code: "not-found" };
						return {
							ok: true,
							data: await writeChatFile(
								folder,
								chatId,
								call.path,
								call.text,
								call.base,
								allows,
								env,
							),
						};
					case "diff":
						return {
							ok: true,
							data: await readChatChanges(folder, chatId, allows, env),
						};
					default:
						return { ok: false, code: "unsupported" };
				}
			} catch (error) {
				return { ok: false, code: codeOf(error) };
			}
		},
	};
}
