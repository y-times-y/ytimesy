/**
 * Who may use this computer's chats from another device (owner decisions,
 * docs/design/local-first-chats.md 3.5): a device signed in to the same
 * account is let in at once. A person who wants to be asked first turns that
 * on here: then a new web session is asked about once with a native dialog,
 * and no answer in time is a "no". A log of who read what and when is kept on
 * this computer only.
 *
 * Main process. The runner worker (a thread) asks through messages
 * (runner-worker.ts) and this answers; the dialog is injected so the flow is
 * tested without Electron. Nothing here is sent anywhere.
 */
import fs from "node:fs";
import path from "node:path";

export type ReadViewer = { readonly id: string; readonly label: string };

export type ReadLogEntry = {
	readonly at: number;
	readonly viewerId: string;
	readonly viewerLabel: string;
	readonly op: string;
	readonly chatId: string;
	readonly outcome: "served" | "denied" | "refused" | "error";
};

type Saved = {
	remoteReads: boolean;
	/** "Ask before a new device can use chats here" (off by default). */
	askFirst: boolean;
	/** viewer id -> its label: the devices a person allowed while asking is on. */
	approved: Record<string, { label: string }>;
	/** viewer id -> when a "no" stops being remembered (it is asked again after). */
	denied: Record<string, number>;
};

const DENY_MEMORY_MS = 5 * 60_000;
const LOG_KEEP = 500;

export type ReadApprovalOptions = {
	readonly directory: string;
	/** Shows the question; true is "Allow". Rejecting or throwing is "Deny". */
	readonly ask: (viewer: ReadViewer) => Promise<boolean>;
	readonly now?: () => number;
	/** How long a person has to answer (the product value is 60 s). */
	readonly timeoutMs?: number;
	/** Development: `YTIMESY_REMOTE_READS=0` turns reads off at launch. */
	readonly initialRemoteReads?: boolean;
};

export class ReadApprovalCenter {
	private saved: Saved;
	private readonly file: string;
	private readonly logFile: string;
	private readonly asking = new Map<string, Promise<"allow" | "deny">>();

	constructor(private readonly options: ReadApprovalOptions) {
		this.file = path.join(options.directory, "read-access.json");
		this.logFile = path.join(options.directory, "read-log.jsonl");
		this.saved = this.load();
		if (options.initialRemoteReads === false) this.saved.remoteReads = false;
	}

	private now() {
		return (this.options.now ?? Date.now)();
	}

	private load(): Saved {
		try {
			const value = JSON.parse(
				fs.readFileSync(this.file, "utf8"),
			) as Partial<Saved>;
			return {
				remoteReads: value.remoteReads !== false,
				askFirst: value.askFirst === true,
				approved: value.approved ?? {},
				denied: value.denied ?? {},
			};
		} catch {
			return { remoteReads: true, askFirst: false, approved: {}, denied: {} };
		}
	}

	private save() {
		fs.mkdirSync(this.options.directory, { recursive: true, mode: 0o700 });
		const temporary = `${this.file}.${process.pid}.tmp`;
		fs.writeFileSync(temporary, JSON.stringify(this.saved), { mode: 0o600 });
		fs.renameSync(temporary, this.file);
	}

	/** "Let my other devices use chats here": on unless turned off here. */
	remoteReads() {
		return this.saved.remoteReads;
	}

	setRemoteReads(allowed: boolean) {
		this.saved.remoteReads = allowed;
		this.save();
	}

	/** Whether a person is asked before a new device is let in. */
	askFirst() {
		return this.saved.askFirst;
	}

	/** Turning it on starts over: every device counts as new, so each is asked about once. */
	setAskFirst(ask: boolean) {
		if (ask && !this.saved.askFirst) {
			this.saved.approved = {};
			this.saved.denied = {};
		}
		this.saved.askFirst = ask;
		this.save();
	}

	/** The devices a person allowed (each revocable; they do not run out). */
	approvals() {
		return Object.entries(this.saved.approved).map(([id, entry]) => ({
			id,
			label: entry.label,
		}));
	}

	revoke(viewerId: string) {
		delete this.saved.approved[viewerId];
		this.save();
	}

	revokeAll() {
		this.saved.approved = {};
		this.save();
	}

	/**
	 * Whether this viewer session may use the chats here. Without "ask first"
	 * it may, at once. With it: a session allowed before is let in; one denied
	 * in the last few minutes is refused without asking again; otherwise a
	 * person is asked, and no answer within the timeout is a "no".
	 */
	async decide(
		viewer: ReadViewer,
		hold: (ms: number) => void,
	): Promise<"allow" | "deny"> {
		if (!this.saved.askFirst) return "allow";
		if (Object.hasOwn(this.saved.approved, viewer.id)) return "allow";
		const denied = this.saved.denied[viewer.id];
		if (denied && denied > this.now()) return "deny";
		const timeoutMs = this.options.timeoutMs ?? 60_000;
		// The viewer waits while a person decides.
		hold(timeoutMs + 5_000);
		let pending = this.asking.get(viewer.id);
		if (!pending) {
			pending = this.askOnce(viewer, timeoutMs).finally(() =>
				this.asking.delete(viewer.id),
			);
			this.asking.set(viewer.id, pending);
		}
		return pending;
	}

	private async askOnce(viewer: ReadViewer, timeoutMs: number) {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<false>((resolve) => {
			timer = setTimeout(() => resolve(false), timeoutMs);
		});
		let allowed = false;
		try {
			allowed = await Promise.race([
				this.options.ask(viewer).catch(() => false),
				timeout,
			]);
		} finally {
			clearTimeout(timer);
		}
		const now = this.now();
		if (allowed) {
			this.saved.approved[viewer.id] = {
				label: cleanViewerLabel(viewer.label),
			};
			delete this.saved.denied[viewer.id];
		} else {
			this.saved.denied[viewer.id] = now + DENY_MEMORY_MS;
		}
		// Old entries do not pile up.
		for (const [id, until] of Object.entries(this.saved.denied))
			if (until <= now) delete this.saved.denied[id];
		this.save();
		return allowed ? ("allow" as const) : ("deny" as const);
	}

	/** One line per read: who, what, when. Stays on this computer. */
	log(entry: ReadLogEntry) {
		try {
			fs.mkdirSync(this.options.directory, { recursive: true, mode: 0o700 });
			fs.appendFileSync(this.logFile, `${JSON.stringify(entry)}\n`, {
				mode: 0o600,
			});
			const lines = fs.readFileSync(this.logFile, "utf8").split("\n");
			if (lines.length > LOG_KEEP * 2)
				fs.writeFileSync(
					this.logFile,
					`${lines.slice(-LOG_KEEP - 1).join("\n")}`,
					{
						mode: 0o600,
					},
				);
		} catch {
			// A log that cannot be written never stops a read that was allowed.
		}
	}

	/** The newest entries first (Settings shows "read from Safari on iPhone, 14:02"). */
	readLog(limit = 100): ReadLogEntry[] {
		try {
			return fs
				.readFileSync(this.logFile, "utf8")
				.split("\n")
				.filter(Boolean)
				.slice(-limit)
				.reverse()
				.map((line) => JSON.parse(line) as ReadLogEntry);
		} catch {
			return [];
		}
	}
}

/** A label from a User-Agent is untrusted: no control or direction characters, one line, short. */
export function cleanViewerLabel(label: string) {
	return label
		.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 64);
}

/** The device in viewerLabel's words (src/domain/viewer-label.ts), as the question says it. */
const DEVICE_PHRASES: Record<string, string> = {
	Mac: "a Mac",
	iPhone: "an iPhone",
	iPad: "an iPad",
	Android: "an Android device",
	Windows: "a Windows computer",
	Linux: "a Linux computer",
};

/** "Chrome on Mac" as the browser ("Chrome") and where it is ("Chrome on a Mac"). */
function viewerWords(label: string) {
	const clean = cleanViewerLabel(label);
	const [, name = "", device = ""] = /^(.*) on (\w+)$/.exec(clean) ?? [];
	const phrase = Object.hasOwn(DEVICE_PHRASES, device)
		? DEVICE_PHRASES[device]
		: undefined;
	const named = phrase ? name : clean;
	const browser = named && named !== "A browser" ? named : "your browser";
	return { browser, where: phrase ? `${browser} on ${phrase}` : browser };
}

/**
 * The question about a new device as a native message box: "Don't allow" is the
 * default and the escape. It names the kind of device, never "this Mac": the
 * browser may be on another one.
 */
export function readQuestion(
	show: (options: {
		type: "question";
		title: string;
		message: string;
		detail: string;
		buttons: string[];
		defaultId: number;
		cancelId: number;
		noLink: true;
	}) => Promise<{ response: number }>,
) {
	return async (viewer: ReadViewer) => {
		const { browser, where } = viewerWords(viewer.label);
		const question = `Use your chats in ${browser}?`;
		const { response } = await show({
			type: "question",
			title: question,
			message: question,
			detail: `You're signed in to ytimesy.com in ${where}. Allow it to see and message the chats on this computer. If that wasn't you, choose Don't allow.`,
			buttons: ["Don't allow", "Allow"],
			defaultId: 0,
			cancelId: 0,
			noLink: true,
		});
		return response === 1;
	};
}
