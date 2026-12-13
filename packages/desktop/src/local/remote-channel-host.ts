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
import type { RemoteBrowser } from "../browser/remote-browser.ts";
import type { RemoteTerminals } from "../terminal/remote-terminals.ts";
import {
	chatFileListed,
	listChatFiles,
	readChatChanges,
	readChatFile,
	writeChatFile,
} from "./chat-files.ts";
import { chatWorktreeToReveal } from "./reveal.ts";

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
const BROWSER: readonly ChannelMethod[] = [
	"browser.watch",
	"browser.control",
	"browser.input",
	"browser.navigate",
];
const TERMINAL: readonly ChannelMethod[] = [
	"terminal.open",
	"terminal.input",
	"terminal.resize",
	"terminal.close",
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
	/** Shells for other devices (the app's main process has them; absent: no terminal here). */
	readonly terminals?: Pick<
		RemoteTerminals,
		"open" | "input" | "resize" | "close"
	>;
	/** The built-in browser for other devices (absent: none here). */
	readonly browser?: Pick<
		RemoteBrowser,
		"watch" | "control" | "input" | "navigate"
	>;
	readonly env?: NodeJS.ProcessEnv;
}): RemoteChannelHost {
	const { terminals, browser } = input;
	const { allows, env } = input;
	const listed = (folder: string, chatId: string, path: string) =>
		chatFileListed(folder, chatId, path, allows, env);
	const done = { ok: true, data: undefined } as const;
	return {
		async serve(call, context) {
			if (call.m === "hello")
				return {
					ok: true,
					data: {
						v: CHANNEL_VERSION,
						calls: [
							...SERVED,
							...(terminals ? TERMINAL : []),
							...(browser ? BROWSER : []),
						],
						scopes: input.scopesOf?.(context.viewer.id) ?? [],
					},
				};
			const { folder, chatId } = context;
			// The built-in browser is the chat's, folder or not.
			if (call.m.startsWith("browser.")) {
				if (!browser) return { ok: false, code: "unsupported" };
				try {
					switch (call.m) {
						case "browser.watch":
							await browser.watch(
								{ viewer: context.viewer, chatId },
								{
									signal: context.signal,
									emit: (line) => context.emit(line),
								},
							);
							return done;
						case "browser.control":
							await browser.control(context.viewer, chatId, call.on);
							return done;
						case "browser.input":
							return (await browser.input(
								context.viewer.id,
								chatId,
								call.events,
							))
								? done
								: { ok: false, code: "not-found" };
						case "browser.navigate":
							return (await browser.navigate(
								context.viewer.id,
								chatId,
								call.url,
							))
								? done
								: { ok: false, code: "not-found" };
						default:
							return { ok: false, code: "unsupported" };
					}
				} catch {
					// The panel's own reason (a blocked address) stays here; the page says it could not.
					return { ok: false, code: "bad-input" };
				}
			}
			if (!folder) return { ok: false, code: "no-folder" };
			try {
				switch (call.m) {
					case "terminal.open": {
						if (!terminals) return { ok: false, code: "unsupported" };
						// The shell starts in the chat's own worktree, under a folder this computer picked.
						const cwd = await chatWorktreeToReveal(folder, chatId, allows, env);
						await terminals.open(
							{
								viewer: context.viewer,
								chatId,
								cwd,
								cols: call.cols,
								rows: call.rows,
								...(call.from !== undefined ? { from: call.from } : {}),
							},
							{ signal: context.signal, emit: (line) => context.emit(line) },
						);
						return { ok: true, data: undefined };
					}
					case "terminal.input":
						if (!terminals) return { ok: false, code: "unsupported" };
						return terminals.input(context.viewer.id, chatId, call.data)
							? { ok: true, data: undefined }
							: { ok: false, code: "not-found" };
					case "terminal.resize":
						if (!terminals) return { ok: false, code: "unsupported" };
						return terminals.resize(
							context.viewer.id,
							chatId,
							call.cols,
							call.rows,
						)
							? { ok: true, data: undefined }
							: { ok: false, code: "not-found" };
					case "terminal.close":
						terminals?.close(context.viewer.id, chatId);
						return { ok: true, data: undefined };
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
