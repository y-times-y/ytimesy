/**
 * The runner (a worker) to main process route for the web's channel
 * (src/domain/remote-channel.ts): the runner opens and decides a browser's
 * call, the main process serves it (Files and Diff, and what owns a window:
 * terminals, the built-in browser). Two small halves over any message
 * channel, so tests wire them back to back.
 *
 * A stream's lines go one at a time: the main process sends a line and waits
 * until the runner says the viewer took it, so a slow viewer slows the source
 * instead of filling memory.
 */
import type { ChannelCall } from "../../../../src/domain/remote-channel.ts";
import type {
	ChannelHandler,
	ComputerAnswer,
} from "../../../../src/server/jobs/device-live-reads.ts";
import type { RemoteChannelHost } from "./remote-channel-host.ts";

type Viewer = { readonly id: string; readonly label: string };
type EmitOutcome = "ok" | "cancelled" | "slow-viewer";

/** Worker to main. */
export type ChannelToMain =
	| {
			readonly type: "channel-call";
			readonly id: number;
			readonly chatId: string;
			readonly folder: string | null;
			readonly call: ChannelCall;
			readonly viewer: Viewer;
	  }
	| { readonly type: "channel-cancel"; readonly id: number }
	| {
			readonly type: "channel-ack";
			readonly id: number;
			readonly seq: number;
			readonly outcome: EmitOutcome;
	  };

/** Main to worker. */
export type ChannelToWorker =
	| {
			readonly type: "channel-emit";
			readonly id: number;
			readonly seq: number;
			readonly data: unknown;
	  }
	| {
			readonly type: "channel-answer";
			readonly id: number;
			readonly answer: ComputerAnswer;
	  };

export function isChannelToMain(value: unknown): value is ChannelToMain {
	const type = (value as { type?: unknown } | null)?.type;
	return (
		type === "channel-call" ||
		type === "channel-cancel" ||
		type === "channel-ack"
	);
}

export function isChannelToWorker(value: unknown): value is ChannelToWorker {
	const type = (value as { type?: unknown } | null)?.type;
	return type === "channel-emit" || type === "channel-answer";
}

/** The worker's half: a ChannelHandler whose calls travel as messages. */
export function workerChannelHandler(channel: {
	post(message: ChannelToMain): void;
	onMessage(listener: (message: ChannelToWorker) => void): void;
	/** The folder this computer picked that the chat works in (null: none). */
	folderOf(chatId: string): string | null;
}): ChannelHandler {
	let next = 1;
	const calls = new Map<
		number,
		{
			emit: (data: unknown) => Promise<EmitOutcome>;
			resolve: (answer: ComputerAnswer) => void;
			queue: Promise<unknown>;
		}
	>();
	channel.onMessage((message) => {
		const call = calls.get(message.id);
		if (!call) return;
		if (message.type === "channel-answer") {
			calls.delete(message.id);
			call.resolve(message.answer);
			return;
		}
		call.queue = call.queue.then(async () => {
			const outcome = await call
				.emit(message.data)
				.catch(() => "cancelled" as const);
			channel.post({
				type: "channel-ack",
				id: message.id,
				seq: message.seq,
				outcome,
			});
		});
	});
	return (chatId, call, context) =>
		new Promise<ComputerAnswer>((resolve) => {
			const id = next++;
			let folder: string | null = null;
			try {
				folder = channel.folderOf(chatId);
			} catch {
				folder = null;
			}
			calls.set(id, { emit: context.emit, resolve, queue: Promise.resolve() });
			const cancel = () => {
				if (!calls.has(id)) return;
				channel.post({ type: "channel-cancel", id });
			};
			if (context.signal.aborted) cancel();
			else context.signal.addEventListener("abort", cancel, { once: true });
			channel.post({
				type: "channel-call",
				id,
				chatId,
				folder,
				call,
				viewer: { id: context.viewer.id, label: context.viewer.label },
			});
		});
}

/** The main process's half: serves the runner's calls against the host. */
export function createMainChannel(host: RemoteChannelHost) {
	const active = new Map<
		number,
		{
			abort: AbortController;
			acks: Map<number, (outcome: EmitOutcome) => void>;
		}
	>();
	return (
		message: ChannelToMain,
		reply: (message: ChannelToWorker) => void,
	) => {
		if (message.type === "channel-cancel") {
			active.get(message.id)?.abort.abort();
			return;
		}
		if (message.type === "channel-ack") {
			const call = active.get(message.id);
			const ack = call?.acks.get(message.seq);
			call?.acks.delete(message.seq);
			ack?.(message.outcome);
			if (message.outcome !== "ok") call?.abort.abort();
			return;
		}
		const abort = new AbortController();
		const acks = new Map<number, (outcome: EmitOutcome) => void>();
		active.set(message.id, { abort, acks });
		let seq = 0;
		const emit = (data: unknown) =>
			new Promise<EmitOutcome>((resolve) => {
				if (abort.signal.aborted) return resolve("cancelled");
				const at = ++seq;
				acks.set(at, resolve);
				abort.signal.addEventListener(
					"abort",
					() => {
						if (acks.delete(at)) resolve("cancelled");
					},
					{ once: true },
				);
				reply({ type: "channel-emit", id: message.id, seq: at, data });
			});
		void host
			.serve(message.call, {
				chatId: message.chatId,
				folder: message.folder,
				viewer: message.viewer,
				signal: abort.signal,
				emit,
			})
			.catch((): ComputerAnswer => ({ ok: false, code: "internal" }))
			.then((answer) => {
				active.delete(message.id);
				reply({ type: "channel-answer", id: message.id, answer });
			});
	};
}

/** One-off handling (tests): a fresh main half per host. */
const mains = new WeakMap<
	RemoteChannelHost,
	ReturnType<typeof createMainChannel>
>();
export function handleWorkerChannelMessage(
	host: RemoteChannelHost,
	message: ChannelToMain,
	reply: (message: ChannelToWorker) => void,
) {
	let main = mains.get(host);
	if (!main) {
		main = createMainChannel(host);
		mains.set(host, main);
	}
	main(message, reply);
}
