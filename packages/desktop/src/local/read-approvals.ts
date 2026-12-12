/**
 * Who may read this computer's chats from another device (owner decisions,
 * docs/design/local-first-chats.md 3.5): reads are ON by default, the first
 * read by a given web session asks a person HERE with a native dialog, no
 * answer in time is a "no", and a log of who read what and when is kept on
 * this computer only.
 *
 * Main process. The runner worker (a thread) asks through messages
 * (runner-worker.ts) and this answers; the dialog is injected so the flow is
 * tested without Electron. Nothing here is sent anywhere.
 */
import fs from "node:fs";
import path from "node:path";
import {
	isRiskyScope,
	normalizeScopes,
	type RemoteScope,
} from "../../../../src/domain/remote-channel.ts";

export type ReadViewer = { readonly id: string; readonly label: string };

export type ReadLogEntry = {
	readonly at: number;
	readonly viewerId: string;
	readonly viewerLabel: string;
	readonly op: string;
	readonly chatId: string;
	readonly outcome: "served" | "denied" | "refused" | "error";
};

type Approved = {
	label: string;
	until: number;
	/** What the browser may do here (an old record has none: Read and Chat). */
	scopes?: RemoteScope[];
	/** When it last asked for anything (epoch ms). */
	lastUsed?: number;
};

type Saved = {
	remoteReads: boolean;
	/** viewer id -> label, when the approval ends, its scopes and last use. */
	approved: Record<string, Approved>;
	/** viewer id -> when a "no" stops being remembered (it is asked again after). */
	denied: Record<string, number>;
	/** `viewer|scope` -> when a "no" to that scope stops being remembered. */
	deniedScopes?: Record<string, number>;
};

/** An allowed browser as Settings lists it. */
export type RemoteBrowser = {
	readonly id: string;
	readonly label: string;
	readonly until: number;
	readonly scopes: readonly RemoteScope[];
	readonly lastUsed?: number;
};

/** What changed for a browser: who listens ends what it may no longer do (live terminals, control). */
export type RemoteAccessChange =
	| {
			readonly kind: "scopes";
			readonly viewerId: string;
			readonly scopes: readonly RemoteScope[];
	  }
	| { readonly kind: "revoked"; readonly viewerId: string };

export const APPROVAL_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;
const DENY_MEMORY_MS = 5 * 60_000;
const LOG_KEEP = 500;
/** Last use is written to disk at most this often per browser (it changes on every request). */
const LAST_USED_WRITE_MS = 60_000;

export type ReadApprovalOptions = {
	readonly directory: string;
	/** Shows the question; true is "Allow". Rejecting or throwing is "Deny". */
	readonly ask: (viewer: ReadViewer) => Promise<boolean>;
	/**
	 * Asks for one of the risky scopes (Edit files, Terminal, Control browser)
	 * for a browser already allowed. Absent: never granted by a question, only
	 * from Settings.
	 */
	readonly askScope?: (
		viewer: ReadViewer,
		scope: RemoteScope,
	) => Promise<boolean>;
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
	private readonly listeners = new Set<(change: RemoteAccessChange) => void>();
	/** viewer id -> when its last use was written. */
	private readonly lastUseWritten = new Map<string, number>();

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
				approved: value.approved ?? {},
				denied: value.denied ?? {},
				deniedScopes: value.deniedScopes ?? {},
			};
		} catch {
			return { remoteReads: true, approved: {}, denied: {}, deniedScopes: {} };
		}
	}

	private save() {
		fs.mkdirSync(this.options.directory, { recursive: true, mode: 0o700 });
		const temporary = `${this.file}.${process.pid}.tmp`;
		fs.writeFileSync(temporary, JSON.stringify(this.saved), { mode: 0o600 });
		fs.renameSync(temporary, this.file);
	}

	/** "Let my other devices read chats on this computer": on unless turned off here. */
	remoteReads() {
		return this.saved.remoteReads;
	}

	setRemoteReads(allowed: boolean) {
		this.saved.remoteReads = allowed;
		this.save();
	}

	/** The browsers allowed now, with their scopes and last use (Settings lists them, each revocable). */
	approvals(): RemoteBrowser[] {
		const now = this.now();
		return Object.entries(this.saved.approved)
			.filter(([, entry]) => entry.until > now)
			.map(([id, entry]) => ({
				id,
				label: entry.label,
				until: entry.until,
				scopes: normalizeScopes(entry.scopes),
				...(entry.lastUsed !== undefined ? { lastUsed: entry.lastUsed } : {}),
			}));
	}

	/** Hears every scope change and revocation (the app ends what is no longer allowed). */
	onChange(listener: (change: RemoteAccessChange) => void) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private tell(change: RemoteAccessChange) {
		for (const listener of this.listeners) {
			try {
				listener(change);
			} catch {
				// One listener's failure never keeps a revocation from the others.
			}
		}
	}

	/**
	 * Settings' switch for one scope of an allowed browser. Read is the browser
	 * itself and is never turned off alone (Revoke does that). False when
	 * nothing changed.
	 */
	setScope(viewerId: string, scope: RemoteScope, on: boolean) {
		const entry = this.saved.approved[viewerId];
		if (!entry || entry.until <= this.now() || scope === "read") return false;
		const current = normalizeScopes(entry.scopes);
		const next = normalizeScopes(
			on ? [...current, scope] : current.filter((held) => held !== scope),
		);
		if (next.length === current.length) return false;
		entry.scopes = next;
		delete this.saved.deniedScopes?.[`${viewerId}|${scope}`];
		this.save();
		this.tell({ kind: "scopes", viewerId, scopes: next });
		return true;
	}

	revoke(viewerId: string) {
		const had = Boolean(this.saved.approved[viewerId]);
		delete this.saved.approved[viewerId];
		for (const key of Object.keys(this.saved.deniedScopes ?? {}))
			if (key.startsWith(`${viewerId}|`)) delete this.saved.deniedScopes?.[key];
		this.save();
		if (had) this.tell({ kind: "revoked", viewerId });
	}

	revokeAll() {
		const ids = Object.keys(this.saved.approved);
		this.saved.approved = {};
		this.save();
		for (const viewerId of ids) this.tell({ kind: "revoked", viewerId });
	}

	private used(viewerId: string, entry: Approved) {
		const now = this.now();
		entry.lastUsed = now;
		if (now - (this.lastUseWritten.get(viewerId) ?? 0) < LAST_USED_WRITE_MS)
			return;
		this.lastUseWritten.set(viewerId, now);
		try {
			this.save();
		} catch {
			// The last use is a courtesy; a request never fails for it.
		}
	}

	/**
	 * Whether this viewer session may read. A session allowed in the last 30
	 * days is let in; one denied in the last few minutes is refused without
	 * asking again; otherwise a person is asked, and no answer within the
	 * timeout is a "no".
	 */
	async decide(
		viewer: ReadViewer,
		hold: (ms: number) => void,
		scope: RemoteScope = "read",
	): Promise<"allow" | "deny"> {
		if (isRiskyScope(scope)) return this.decideScope(viewer, hold, scope);
		const now = this.now();
		const approved = this.saved.approved[viewer.id];
		if (approved && approved.until > now) {
			if (!normalizeScopes(approved.scopes).includes(scope)) return "deny";
			this.used(viewer.id, approved);
			return "allow";
		}
		const denied = this.saved.denied[viewer.id];
		if (denied && denied > now) return "deny";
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

	/**
	 * A risky scope (Edit files, Terminal, Control browser) for a browser
	 * already allowed here: held, or asked once with Deny as the default; a
	 * "no" is remembered a few minutes. A browser not allowed gets none.
	 */
	private async decideScope(
		viewer: ReadViewer,
		hold: (ms: number) => void,
		scope: RemoteScope,
	): Promise<"allow" | "deny"> {
		const now = this.now();
		const approved = this.saved.approved[viewer.id];
		if (!approved || approved.until <= now) return "deny";
		if (normalizeScopes(approved.scopes).includes(scope)) {
			this.used(viewer.id, approved);
			return "allow";
		}
		const key = `${viewer.id}|${scope}`;
		const denied = this.saved.deniedScopes?.[key];
		if (denied && denied > now) return "deny";
		const ask = this.options.askScope;
		if (!ask) return "deny";
		const timeoutMs = this.options.timeoutMs ?? 60_000;
		hold(timeoutMs + 5_000);
		let pending = this.asking.get(key);
		if (!pending) {
			pending = this.askScopeOnce(viewer, scope, timeoutMs, ask).finally(() =>
				this.asking.delete(key),
			);
			this.asking.set(key, pending);
		}
		return pending;
	}

	private async askScopeOnce(
		viewer: ReadViewer,
		scope: RemoteScope,
		timeoutMs: number,
		ask: NonNullable<ReadApprovalOptions["askScope"]>,
	) {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<false>((resolve) => {
			timer = setTimeout(() => resolve(false), timeoutMs);
		});
		let allowed = false;
		try {
			allowed = await Promise.race([
				ask(viewer, scope).catch(() => false),
				timeout,
			]);
		} finally {
			clearTimeout(timer);
		}
		const entry = this.saved.approved[viewer.id];
		// Revoked while the question was open: nothing to grant.
		if (!entry) return "deny" as const;
		const key = `${viewer.id}|${scope}`;
		if (allowed) {
			entry.scopes = normalizeScopes([...normalizeScopes(entry.scopes), scope]);
			delete this.saved.deniedScopes?.[key];
		} else {
			this.saved.deniedScopes ??= {};
			this.saved.deniedScopes[key] = this.now() + DENY_MEMORY_MS;
		}
		for (const [name, until] of Object.entries(this.saved.deniedScopes ?? {}))
			if (until <= this.now()) delete this.saved.deniedScopes?.[name];
		this.save();
		if (allowed)
			this.tell({
				kind: "scopes",
				viewerId: viewer.id,
				scopes: normalizeScopes(entry.scopes),
			});
		return allowed ? ("allow" as const) : ("deny" as const);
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
				until: now + APPROVAL_DAYS * DAY_MS,
				scopes: normalizeScopes(undefined),
				lastUsed: now,
			};
			this.lastUseWritten.set(viewer.id, now);
			delete this.saved.denied[viewer.id];
		} else {
			this.saved.denied[viewer.id] = now + DENY_MEMORY_MS;
		}
		// Old entries do not pile up.
		for (const [id, entry] of Object.entries(this.saved.approved))
			if (entry.until <= now) delete this.saved.approved[id];
		for (const [id, until] of Object.entries(this.saved.denied))
			if (until <= now) delete this.saved.denied[id];
		this.save();
		// Settings lists the new browser now.
		if (allowed)
			this.tell({
				kind: "scopes",
				viewerId: viewer.id,
				scopes: normalizeScopes(undefined),
			});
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

/** The first-read question as a native message box: "Deny" is the default and the escape. */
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
		const { response } = await show({
			type: "question",
			title: "Read your chats?",
			message: `${cleanViewerLabel(viewer.label) || "A browser"} wants to read your chats on this computer.`,
			detail: `If you allow it, this signed-in browser can read your chats here while this computer is on, for ${APPROVAL_DAYS} days. If you did not just open ytimesy there, choose Deny.`,
			buttons: ["Deny", `Allow for ${APPROVAL_DAYS} days`],
			defaultId: 0,
			cancelId: 0,
			noLink: true,
		});
		return response === 1;
	};
}

const SCOPE_ASK: Record<
	Exclude<RemoteScope, "read" | "chat">,
	{ title: string; does: string; detail: string }
> = {
	edit: {
		title: "Edit files?",
		does: "wants to save files in your chats' folders on this computer",
		detail:
			"If you allow it, it can change files in a chat's folder here until you turn Edit files off in Settings or revoke this browser.",
	},
	terminal: {
		title: "Open a terminal?",
		does: "wants to open a terminal on this computer",
		detail:
			"If you allow it, it can run any command in a chat's folder here until you turn Terminal off in Settings or revoke this browser.",
	},
	browser: {
		title: "Control the browser?",
		does: "wants to click and type in ytimesy's browser on this computer",
		detail:
			"If you allow it, it can use the pages your chats open here, signed in as you are, until you turn Control browser off in Settings or revoke this browser.",
	},
};

/** The question for one risky scope as a native message box: "Deny" is the default and the escape. */
export function scopeQuestion(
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
	return async (viewer: ReadViewer, scope: RemoteScope) => {
		if (scope === "read" || scope === "chat") return false;
		const copy = SCOPE_ASK[scope];
		const { response } = await show({
			type: "question",
			title: copy.title,
			message: `${cleanViewerLabel(viewer.label) || "A browser"} ${copy.does}.`,
			detail: copy.detail,
			buttons: ["Deny", "Allow"],
			defaultId: 0,
			cancelId: 0,
			noLink: true,
		});
		return response === 1;
	};
}
