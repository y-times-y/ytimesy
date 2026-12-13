import {
	argsDigest,
	COMPUTER_OPS,
	type DeviceToHub,
	frameChunks,
	type HubToDevice,
	isChannelOp,
	READ_APPROVAL_TIMEOUT_MS,
	READ_OPS,
	type ReadArgs,
	type ReadError,
	type ReadLine,
} from "#/domain/device-hub-protocol";
import {
	type ChannelCall,
	isRiskyScope,
	parseChannelRequest,
	type RemoteScope,
	scopeOf,
	scopeRefusal,
} from "#/domain/remote-channel";
import {
	fromBase64Url,
	openSealed,
	type SealingKey,
	sealedContext,
} from "#/domain/sealed-box";
import {
	parseSealedMessage,
	type SealedMessage,
} from "#/domain/sealed-message";
import { verifyReadRequest } from "#/domain/turn-box-grant";

/**
 * The computer's side of a live read (docs/design/local-first-chats.md 3.5):
 * a web or phone viewer's request arrives from the hub as a frame carrying
 * the edge's signed envelope. This code checks it AGAIN, on the computer, and
 * answers only from the computer's own data:
 *
 * - the signature, the expiry (60 s) and a single-use nonce (a replay is
 *   refused here even if the hub's own check was bypassed);
 * - the envelope names THIS computer and the PAIRED account;
 * - the arguments are the ones the edge signed for (digest);
 * - the per-computer `remote_reads` setting is on;
 * - the chat is in this computer's store;
 * - first read by a viewer session: a person on this computer is asked, and
 *   no answer in time is a "no".
 *
 * Content is read through `LiveReadHandler`, which the desktop app fulfils
 * from its local store (packages/desktop/src/local/store-chats/live-reads.ts).
 * Error frames carry a code, never text from a chat.
 */
export interface LiveReadHandler {
	/** The chat is in this computer's store (and so is this account's). */
	has(chatId: string): boolean | Promise<boolean>;
	page(
		chatId: string,
		args: Pick<ReadArgs, "turns" | "beforeId">,
	): Promise<unknown>;
	since(chatId: string, rev: number): Promise<unknown>;
	/** Calls `emit` for each change from `rev` on, until `signal` aborts. */
	subscribe(
		chatId: string,
		rev: number,
		emit: (delta: unknown) => Promise<void>,
		signal: AbortSignal,
	): Promise<void>;
	detail(chatId: string, itemId: string): Promise<unknown | null>;
	blob(
		chatId: string,
		hash: string,
		range: { from?: number; to?: number },
	): Promise<Uint8Array | null>;
	canvas(chatId: string, canvasId: string | undefined): Promise<unknown | null>;
	files(chatId: string, path: string | undefined): Promise<unknown>;
	titles(chatIds: readonly string[]): Promise<Record<string, string>>;
	/**
	 * The computer ops (docs/design/local-only-chats.md 4.3). Optional: a
	 * handler without one answers `unsupported`. `list` is one page of this
	 * computer's chats and project groups; `send` hands a message (and, for a
	 * new chat, the project and folder id to start it in) to the computer's own
	 * send; `stop` ends a running turn of a chat; `place` checks a project and a
	 * folder id this computer allows and answers the new chat's id.
	 */
	list?(args: Pick<ReadArgs, "cursor" | "limit" | "query">): Promise<unknown>;
	send?(
		chatId: string,
		input: {
			messageId: string;
			message: SealedMessage;
			newChat?: { projectId: string; folderId: string };
		},
	): Promise<ComputerAnswer>;
	stop?(chatId: string): Promise<ComputerAnswer>;
	place?(input: {
		newChat: { projectId: string; folderId: string };
	}): Promise<ComputerAnswer>;
	/**
	 * The web's channel for one chat (src/domain/remote-channel.ts): Files,
	 * Diff and the rest, served by the app. Optional: without it the channel
	 * op answers `unsupported`.
	 */
	channel?: ChannelHandler;
}

/**
 * Serves one channel call for a chat this computer holds, already opened and
 * decided by scope. `emit` streams a line of data to the viewer (a stream
 * call); the answer ends the request. `signal` aborts when the viewer leaves
 * or the browser is revoked here.
 */
export type ChannelHandler = (
	chatId: string,
	call: ChannelCall,
	context: {
		readonly viewer: { readonly id: string; readonly label: string };
		readonly signal: AbortSignal;
		readonly emit: (
			data: unknown,
		) => Promise<"ok" | "cancelled" | "slow-viewer">;
	},
) => Promise<ComputerAnswer>;

/** What a computer op's handler answers: data for the viewer, or a code for why not. */
export type ComputerAnswer =
	| { readonly ok: true; readonly data: unknown }
	| { readonly ok: false; readonly code: ReadError | `scope-${RemoteScope}` };

export type ReadLogEntry = {
	at: number;
	viewerId: string;
	viewerLabel: string;
	op: string;
	chatId: string;
	outcome: "served" | "denied" | "refused" | "error";
};

export interface ReadApprovals {
	/**
	 * Whether this viewer session may do what needs `scope` (a read when
	 * absent). It may ask a person (calling `hold` with how long the viewer
	 * should wait). It never throws: a failure or no answer is "deny".
	 */
	decide(
		viewer: { id: string; label: string },
		hold: (ms: number) => void,
		scope?: RemoteScope,
	): Promise<"allow" | "deny">;
	log(entry: ReadLogEntry): void;
}

export type LiveReadOptions = {
	readonly deviceId: string;
	/** The paired account's id (from the device identity). */
	readonly account: string;
	/** The edge's public key (raw base64), fetched and pinned by the caller; null: not known yet. */
	readonly edgeKey: () => Promise<string | null>;
	readonly handler: LiveReadHandler;
	/** This computer's sealing keys, newest first: a web send is opened with the one it was sealed to. Absent: sends are refused. */
	readonly sealingKeys?: () => readonly SealingKey[];
	/** The per-computer setting "let my other devices read chats on this computer". */
	readonly remoteReads: () => boolean;
	readonly approvals: ReadApprovals;
	readonly now?: () => number;
	/** Pings on a quiet subscription, so the hub's idle timer does not end it. */
	readonly subscribePingMs?: number;
	/** The longest a frame may wait for the viewer's credit before the stream is dropped. */
	readonly creditWaitMs?: number;
	/** A subscription ends by itself after this long; the viewer subscribes again from its revision. */
	readonly subscribeMaxMs?: number;
	/**
	 * The ops this app serves (all of them when absent). Development drops the
	 * channel to act as an app from before it (dev-hooks.ts).
	 */
	readonly knownOps?: readonly string[];
};

const NONCE_MEMORY = 2_000;
const BLOB_PIECE_BYTES = 96 * 1024;

type Active = {
	credits: number;
	waiters: (() => void)[];
	abort: AbortController;
	/** The viewer session it serves, once the envelope is open (revocation ends its requests). */
	viewerId: string;
	/** Ended because the browser was revoked on this computer. */
	revoked: boolean;
};

export class LiveReadService {
	private readonly nonces = new Map<string, number>();
	private readonly active = new Map<string, Active>();

	constructor(private readonly options: LiveReadOptions) {}

	private now() {
		return (this.options.now ?? Date.now)();
	}

	/** Credits the hub returned for a stream's frames. */
	credit(reqId: string, n: number) {
		const active = this.active.get(reqId);
		if (!active) return;
		active.credits += n;
		for (const wake of active.waiters.splice(0)) wake();
	}

	cancel(reqId: string) {
		const active = this.active.get(reqId);
		if (!active) return;
		active.abort.abort();
		for (const wake of active.waiters.splice(0)) wake();
	}

	/**
	 * A browser was revoked here: every request it has in flight ends now with
	 * `revoked` (live streams included). Answers how many were ended.
	 */
	cancelViewer(viewerId: string) {
		let ended = 0;
		for (const [reqId, active] of this.active) {
			if (!viewerId || active.viewerId !== viewerId) continue;
			active.revoked = true;
			this.cancel(reqId);
			ended++;
		}
		return ended;
	}

	/** The connection is gone: nothing can be sent, stop every stream. */
	cancelAll() {
		for (const reqId of [...this.active.keys()]) this.cancel(reqId);
	}

	private consumeNonce(nonce: string, expiresAt: number) {
		const now = this.now();
		for (const [key, until] of this.nonces)
			if (until <= now) this.nonces.delete(key);
		if (this.nonces.has(nonce)) return false;
		if (this.nonces.size >= NONCE_MEMORY) {
			// Refuse rather than forget: a full memory must not reopen replays.
			return false;
		}
		this.nonces.set(nonce, expiresAt + 60_000);
		return true;
	}

	/** Handles one request frame; resolves when the stream has ended. */
	async handle(
		frame: Extract<HubToDevice, { t: "req" }>,
		send: (frame: DeviceToHub) => void,
	) {
		const { reqId } = frame;
		const startedAt = this.now();
		const state: Active = {
			credits: frame.window,
			waiters: [],
			abort: new AbortController(),
			viewerId: "",
			revoked: false,
		};
		this.active.set(reqId, state);
		const fail = (code: ReadError | `scope-${RemoteScope}`) =>
			send({ t: "err", reqId, code });
		let viewer = { id: "", label: "" };
		let chatId = "";
		let op = "";
		const log = (outcome: ReadLogEntry["outcome"]) =>
			this.options.approvals.log({
				at: this.now(),
				viewerId: viewer.id,
				viewerLabel: viewer.label,
				op,
				chatId,
				outcome,
			});
		try {
			const key = await this.options.edgeKey();
			if (!key) return fail("internal");
			const envelope = await verifyReadRequest(key, frame.envelope, this.now());
			if (!envelope) return fail("expired");
			viewer = { id: envelope.viewerId, label: envelope.viewerLabel };
			state.viewerId = envelope.viewerId;
			chatId = envelope.chatId;
			op = envelope.op;
			if (
				envelope.deviceId !== this.options.deviceId ||
				envelope.userId !== this.options.account
			) {
				log("refused");
				return fail("forbidden");
			}
			if (
				!((this.options.knownOps ?? READ_OPS) as readonly string[]).includes(
					envelope.op,
				)
			) {
				log("refused");
				return fail("bad-request");
			}
			if ((await argsDigest(frame.args)) !== envelope.argsDigest) {
				log("refused");
				return fail("forbidden");
			}
			if (!this.consumeNonce(envelope.nonce, envelope.expiresAt)) {
				log("refused");
				return fail("replayed");
			}
			if (!this.options.remoteReads()) {
				log("refused");
				return fail("reads-off");
			}
			const computerOp = (COMPUTER_OPS as readonly string[]).includes(
				envelope.op,
			);
			if (computerOp && !this.options.handler[envelope.op as "list"]) {
				log("refused");
				return fail("unsupported");
			}
			// A write that starts a chat needs the person's remote-starts setting, as the edge signed it.
			if (
				(envelope.op === "place" ||
					(envelope.op === "send" && frame.args.newChat)) &&
				frame.args.starts !== true
			) {
				log("refused");
				return fail("starts-off");
			}
			// The list and a place name no chat; a send that starts one names a chat that does not exist yet.
			const namesChat =
				envelope.op !== "titles" &&
				envelope.op !== "list" &&
				envelope.op !== "place" &&
				!(envelope.op === "send" && frame.args.newChat);
			if (namesChat && !(await this.options.handler.has(envelope.chatId))) {
				log("refused");
				return fail("not-found");
			}
			const hold = (ms: number) => send({ t: "hold", reqId, ms });
			if (isChannelOp(envelope.op)) {
				if (!this.options.handler.channel) {
					log("refused");
					return fail("unsupported");
				}
				const call = await this.openChannelCall(chatId, frame.args);
				if (!call) {
					log("refused");
					return fail("bad-input");
				}
				const scope = scopeOf(call);
				// The browser itself first, then the one scope the call needs.
				if ((await this.options.approvals.decide(viewer, hold)) !== "allow") {
					log("denied");
					return fail("denied");
				}
				if (
					isRiskyScope(scope) &&
					(await this.options.approvals.decide(viewer, hold, scope)) !== "allow"
				) {
					log("denied");
					return fail(scopeRefusal(scope) as `scope-${RemoteScope}`);
				}
				if (state.abort.signal.aborted)
					return state.revoked ? fail("revoked") : undefined;
				const answer = await this.options.handler.channel(chatId, call, {
					viewer,
					signal: state.abort.signal,
					emit: (data) =>
						this.emit({ t: "delta", data }, { reqId, state, send }),
				});
				if (state.revoked) {
					log("denied");
					return fail("revoked");
				}
				if (state.abort.signal.aborted) return;
				if (!answer.ok) {
					log("error");
					return fail(answer.code);
				}
				if (answer.data !== undefined) {
					const sent = await this.emit(
						{ t: "result", data: answer.data },
						{ reqId, state, send },
					);
					if (sent === "cancelled")
						return state.revoked ? fail("revoked") : undefined;
					if (sent !== "ok") {
						log("error");
						return fail(sent);
					}
				}
				log("served");
				send({ t: "end", reqId });
				return;
			}
			const decision = await this.options.approvals.decide(viewer, hold);
			if (decision !== "allow") {
				log("denied");
				return fail("denied");
			}
			if (state.abort.signal.aborted) return;
			const outcome = await this.serve(envelope.op, chatId, frame.args, {
				reqId,
				state,
				send,
			});
			if (outcome === "cancelled")
				return state.revoked ? fail("revoked") : undefined;
			if (outcome === "ok") {
				log("served");
				// How long this computer took (milliseconds): the viewer sees it on the end line.
				send({
					t: "end",
					reqId,
					ms: Math.max(0, Math.round(this.now() - startedAt)),
				});
			} else {
				log("error");
				fail(outcome);
			}
		} catch {
			log("error");
			if (state.revoked) fail("revoked");
			else if (!state.abort.signal.aborted) fail("internal");
		} finally {
			this.active.delete(reqId);
		}
	}

	/**
	 * A web send's message: opened with the computer's key it was sealed to, for
	 * exactly this device, chat and message id (a message sealed for another chat
	 * or id does not open), and only if it is a message.
	 */
	private async openMessage(
		chatId: string,
		messageId: string,
		sealed: string,
	): Promise<SealedMessage | null> {
		let bytes: Uint8Array;
		try {
			bytes = fromBase64Url(sealed);
		} catch {
			return null;
		}
		const context = sealedContext(this.options.deviceId, chatId, messageId);
		for (const key of this.options.sealingKeys?.() ?? []) {
			try {
				const plaintext = await openSealed(key.private, bytes, context);
				return parseSealedMessage(plaintext);
			} catch {
				// Not this key: try the next (a message sealed just before a rotation).
			}
		}
		return null;
	}

	/**
	 * A channel request: opened with the computer's key it was sealed to, for
	 * exactly this device, chat and request id, and only if it is a call this
	 * version knows (null otherwise).
	 */
	private async openChannelCall(
		chatId: string,
		args: ReadArgs,
	): Promise<ChannelCall | null> {
		if (!args.messageId || !args.sealed) return null;
		let bytes: Uint8Array;
		try {
			bytes = fromBase64Url(args.sealed);
		} catch {
			return null;
		}
		const context = sealedContext(
			this.options.deviceId,
			chatId,
			args.messageId,
		);
		for (const key of this.options.sealingKeys?.() ?? []) {
			try {
				const plaintext = await openSealed(key.private, bytes, context);
				return (
					parseChannelRequest(new TextDecoder().decode(plaintext))?.call ?? null
				);
			} catch {
				// Not this key: try the next.
			}
		}
		return null;
	}

	private async emit(
		line: ReadLine,
		context: {
			reqId: string;
			state: Active;
			send: (frame: DeviceToHub) => void;
		},
	): Promise<"ok" | "cancelled" | "slow-viewer"> {
		const { reqId, state, send } = context;
		for (const piece of frameChunks(`${JSON.stringify(line)}\n`)) {
			const waitedFrom = this.now();
			while (state.credits <= 0) {
				if (state.abort.signal.aborted) return "cancelled";
				if (this.now() - waitedFrom > (this.options.creditWaitMs ?? 10_000))
					return "slow-viewer";
				await new Promise<void>((resolve) => {
					const timer = setTimeout(resolve, 250);
					state.waiters.push(() => {
						clearTimeout(timer);
						resolve();
					});
				});
			}
			if (state.abort.signal.aborted) return "cancelled";
			state.credits--;
			send({ t: "chunk", reqId, data: piece });
		}
		return "ok";
	}

	private async serve(
		op: string,
		chatId: string,
		args: ReadArgs,
		context: {
			reqId: string;
			state: Active;
			send: (frame: DeviceToHub) => void;
		},
	): Promise<"ok" | "cancelled" | ReadError | `scope-${RemoteScope}`> {
		const { handler } = this.options;
		const result = async (data: unknown) => {
			if (data === null || data === undefined) return "not-found" as const;
			const sent = await this.emit({ t: "result", data }, context);
			return sent === "ok" ? ("ok" as const) : sent;
		};
		const answered = async (answer: ComputerAnswer | undefined) => {
			if (!answer) return "unsupported" as const;
			return answer.ok ? result(answer.data) : answer.code;
		};
		if (op === "list" && handler.list) return result(await handler.list(args));
		if (op === "stop" && handler.stop)
			return answered(await handler.stop(chatId));
		if (op === "place" && handler.place) {
			if (!args.newChat) return "bad-request";
			return answered(await handler.place({ newChat: args.newChat }));
		}
		if (op === "send" && handler.send) {
			if (!args.messageId || !args.sealed) return "bad-request";
			const message = await this.openMessage(
				chatId,
				args.messageId,
				args.sealed,
			);
			if (!message) return "bad-request";
			return answered(
				await handler.send(chatId, {
					messageId: args.messageId,
					message,
					...(args.newChat ? { newChat: args.newChat } : {}),
				}),
			);
		}
		if (op === "list" || op === "send" || op === "stop" || op === "place")
			return "unsupported";
		if (op === "page") return result(await handler.page(chatId, args));
		if (op === "since")
			return result(await handler.since(chatId, args.rev ?? 0));
		if (op === "detail") {
			if (!args.itemId) return "bad-request";
			return result(await handler.detail(chatId, args.itemId));
		}
		if (op === "canvas")
			return result(await handler.canvas(chatId, args.canvasId));
		if (op === "files") return result(await handler.files(chatId, args.path));
		if (op === "titles")
			return result(await handler.titles(args.chatIds ?? [chatId]));
		if (op === "blob") {
			if (!args.hash) return "bad-request";
			const bytes = await handler.blob(chatId, args.hash, {
				...(args.from !== undefined ? { from: args.from } : {}),
				...(args.to !== undefined ? { to: args.to } : {}),
			});
			if (!bytes) return "not-found";
			for (let at = 0; at < bytes.length || at === 0; at += BLOB_PIECE_BYTES) {
				const piece = bytes.subarray(at, at + BLOB_PIECE_BYTES);
				const sent = await this.emit(
					{
						t: "blob",
						b64: Buffer.from(piece).toString("base64"),
						last: at + BLOB_PIECE_BYTES >= bytes.length,
					},
					context,
				);
				if (sent !== "ok") return sent;
				if (bytes.length === 0) break;
			}
			return "ok";
		}
		// subscribe
		const { state } = context;
		let reason: "slow-viewer" | "max" | null = null;
		const stop = (why: "slow-viewer" | "max") => {
			reason ??= why;
			state.abort.abort();
		};
		const ping = setInterval(() => {
			void this.emit({ t: "ping" }, context).then((outcome) => {
				if (outcome === "slow-viewer") stop("slow-viewer");
			});
		}, this.options.subscribePingMs ?? 20_000);
		const limit = setTimeout(
			() => stop("max"),
			this.options.subscribeMaxMs ?? 30 * 60_000,
		);
		try {
			await handler.subscribe(
				chatId,
				args.rev ?? 0,
				async (delta) => {
					const sent = await this.emit({ t: "delta", data: delta }, context);
					if (sent === "slow-viewer") stop("slow-viewer");
				},
				state.abort.signal,
			);
		} finally {
			clearInterval(ping);
			clearTimeout(limit);
		}
		// Ended by its own time limit: a clean end (the viewer subscribes again
		// from its revision). Cancelled by the hub (the viewer left): nothing to say.
		if (reason === "slow-viewer") return "slow-viewer";
		return reason === "max" ? "ok" : "cancelled";
	}
}

/** The first-read approval: the default when no dialog exists (a headless runner) is to deny, never allow. */
export const denyAllApprovals: ReadApprovals = {
	decide: async () => "deny",
	log: () => undefined,
};

/** Waits for a decision with the product timeout (deny when nobody answers). */
export async function decideWithin(
	ask: Promise<"allow" | "deny">,
	ms = READ_APPROVAL_TIMEOUT_MS,
): Promise<"allow" | "deny"> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<"deny">((resolve) => {
		timer = setTimeout(() => resolve("deny"), ms);
	});
	try {
		return await Promise.race([ask.catch(() => "deny" as const), timeout]);
	} finally {
		clearTimeout(timer);
	}
}
