/**
 * The local chat store (docs/design/local-first-chats.md, section 3.2): one
 * SQLite database per account under `<userData>/chats/<account>/`, through
 * `node:sqlite`, WAL, with the content of every item, message, tool-journal
 * result, canvas and blob sealed field by field (crypto.ts). Ids, states,
 * timestamps, revisions, kinds and sizes stay plain: queries need them.
 *
 * Phase 1: the server stays the source of truth. This store is written beside
 * it (local-turn-session.ts) and compared with it (parity.ts).
 *
 * Durability (spike section 3): `kill -9` never loses a committed transaction
 * in any setting. Progress items commit with `synchronous=NORMAL`; the writes
 * that end a step or a turn (message receipt, checkpoint, finalize) commit
 * with `synchronous=FULL` and `fullfsync` (on macOS plain FULL does not flush
 * the drive's cache; power loss is what the setting decides).
 *
 * The interface is narrow on purpose: a SQLCipher swap changes this file and
 * `crypto.ts`, nothing that calls it.
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { AgentTaskToolResponse } from "../../../../../src/domain/agent-task-tool.ts";
import type { ApiTokenUsage } from "../../../../../src/domain/api-token-usage.ts";
import type {
	BackgroundCommandRecord,
	OpenCommands,
} from "../../../../../src/domain/background-command.ts";
import { normalizeChatTitle } from "../../../../../src/domain/chat-title.ts";
import { startsTurn } from "../../../../../src/domain/child-task-activity.ts";
import type { LocalUsageRow } from "../../../../../src/domain/local-chat-reads.ts";
import type {
	OutboxEntry,
	QueuedSend,
} from "../../../../../src/domain/local-outgoing.ts";
import {
	type SessionItem,
	sessionTitleFromText,
} from "../../../../../src/domain/session-item.ts";
import { continuesStretch } from "../../../../../src/domain/work-stretch.ts";
import { folderKey } from "../folder-key.ts";
import { Sealer } from "./crypto.ts";

/** Forward-only. Each runs in one transaction, after a backup copy of an existing database. */
const MIGRATIONS: readonly { version: number; sql: string }[] = [
	{
		version: 1,
		sql: `
create table chat (
  id text primary key,
  state text not null default 'idle',
  items_rev integer not null default 0,
  created_at integer not null,
  updated_at integer not null,
  incomplete integer not null default 0,
  incomplete_reason text
);
create table item (
  chat_id text not null,
  position integer not null,
  item_id text,
  kind text,
  starts_turn integer not null default 0,
  rev integer not null,
  hash blob not null,
  view_hash blob not null,
  body blob not null,
  primary key (chat_id, position)
) without rowid;
create index item_by_id on item(chat_id, item_id);
create table turn (
  id text primary key,
  chat_id text not null,
  state text not null,
  first_item_id text,
  owner_epoch text not null,
  run_attempts integer not null default 0,
  started_at integer not null,
  ended_at integer
);
create index turn_by_state on turn(state);
create table message (
  chat_id text not null,
  position integer not null,
  turn_id text not null,
  hash blob not null,
  body blob not null,
  primary key (chat_id, position)
) without rowid;
create table tool_journal (
  chat_id text not null,
  request_id text not null,
  owner_epoch text not null,
  status text not null,
  body blob,
  updated_at integer not null,
  primary key (chat_id, request_id)
) without rowid;
create table canvas (
  chat_id text not null,
  canvas_id text not null,
  rev integer not null,
  hash blob not null,
  body blob not null,
  primary key (chat_id, canvas_id)
) without rowid;
create table blob (
  hash text primary key,
  bytes integer not null,
  mime text,
  created_at integer not null
);
create table parity (
  chat_id text not null,
  checked_at integer not null,
  ok integer not null,
  server_items integer not null,
  local_items integer not null,
  mismatches integer not null
);
`,
	},
	{
		// Phase 2: what the page needs to open a chat without the server. from_start:
		// the local copy holds the chat from its first item (a chat that began before
		// the store existed starts mid-way and is read from the server). title and
		// meta are sealed (the title is content).
		version: 2,
		sql: `
alter table chat add column from_start integer not null default 0;
alter table chat add column title blob;
alter table chat add column meta blob;
`,
	},
	{
		// Phase 4: messages sent from another of the person's devices, pulled from
		// the server's sealed transit queue (the server deletes its copy only after
		// this write). The body is sealed (it is the person's text).
		version: 3,
		sql: `
create table inbox (
  message_id text primary key,
  chat_id text not null,
  received_at integer not null,
  body blob not null
);
`,
	},
	{
		// Sends the computer took that the server does not hold yet. outbox: the
		// turn runs here, its registration is unanswered. queue: waits for the
		// chat to be idle, in order (seq). Bodies are sealed (they hold the text).
		version: 4,
		sql: `
create table outbox (
  turn_id text primary key,
  chat_id text not null,
  created_at integer not null,
  body blob not null
);
create table queue (
  message_id text primary key,
  chat_id text not null,
  seq integer not null,
  body blob not null
);
create index queue_by_chat on queue(chat_id, seq);
`,
	},
	{
		// Local-only mode: a folder group is a project of this computer and the
		// server holds no row for it. The id comes from the folder (stable, never
		// the name); the name and the folder are sealed (they are the person's).
		version: 5,
		sql: `
create table local_project (
  id text primary key,
  created_at integer not null,
  y2 integer not null default 1,
  body blob not null
);
`,
	},
	{
		// Helpers of chats whose content stays on this computer: a helper is a
		// chat of its own (its items are in `chat`) with a parent and a role, here.
		// The record (title, brief, budget, workspace) is sealed. running: 1 while
		// its turn runs; a launch that finds it set marks the helper interrupted.
		version: 6,
		sql: `
create table local_helper (
  id text primary key,
  root_id text not null,
  parent_id text not null,
  running integer not null default 0,
  created_at integer not null,
  body blob not null
);
create index local_helper_by_root on local_helper(root_id);
`,
	},
	{
		// Several named Super agents per project (src/domain/super-agents.ts).
		// A project's primary is its Y² chat (localY2ChatId) and needs no row
		// until the person names it; an added one has a row and its own chat id.
		// The name and role are sealed (they are the person's words). removed:
		// the agent is gone and its chat is never listed again.
		version: 7,
		sql: `
create table local_super_agent (
  id text primary key,
  project_id text not null,
  rank integer not null,
  ask_first integer not null default 0,
  removed integer not null default 0,
  created_at integer not null,
  body blob not null
);
create index local_super_agent_by_project on local_super_agent(project_id);
`,
	},
	{
		// The model a turn ran on (the Usage tab's per-turn attribution; absent on older turns).
		version: 8,
		sql: "alter table turn add column model_id text;",
	},
	{
		// What a chat here asked to be woken for (src/server/jobs/local-chat-wakes.ts). Sealed: it is the chat's own words.
		version: 9,
		sql: "create table local_wake (id text primary key, body blob not null);",
	},
	{
		// When a chat's present stretch of work began (src/domain/work-stretch.ts). Written only by receiveTurn.
		version: 10,
		sql: "alter table chat add column work_started_at integer;",
	},
];

import {
	moveSuperAgent,
	nextSuperAgentRank,
	orderedSuperAgents,
	SUPER_AGENTS_PER_PROJECT,
	type SuperAgent,
} from "../../../../../src/domain/super-agents.ts";
import type { LocalWake } from "../../../../../src/server/jobs/local-chat-wakes.ts";
import type { LocalHelperRecord } from "../../../../../src/server/jobs/local-helpers.ts";

export type StoreHook = (point: string) => void;

export type ChatStoreOptions = {
	readonly now?: () => number;
	/** Fault injection: called before BEGIN, before COMMIT and after COMMIT of every write (`name:before|mid|after`). */
	readonly hook?: StoreHook;
	/** Daily backups kept (default 3). */
	readonly backupsKept?: number;
	/**
	 * Another process's look at the database (the diagnostics check in the main
	 * process while the runner worker owns it): never creates, migrates, backs
	 * up or sets anything aside; throws when the file is missing or unsound.
	 */
	readonly passive?: boolean;
};

export type OpenInfo = {
	/** The database failed its integrity check: it was set aside, and this is where. */
	readonly setAside?: string;
	/** A backup was restored in its place. */
	readonly restoredFrom?: string;
};

export type DurableWrite = "receipt" | "checkpoint" | "finalize";

export type ItemSummary = {
	readonly position: number;
	readonly itemId: string | null;
	readonly kind: string | null;
	readonly rev: number;
	/** The keyed hash of the item as the parity check compares it. */
	readonly hash: string;
};

export type ChatSummary = {
	readonly id: string;
	readonly state: string;
	readonly itemsRev: number;
	readonly incomplete: boolean;
	readonly incompleteReason: string | null;
	readonly updatedAt: number;
};

/** What the page's display fields keep per chat (sealed): the server's view fields as last read, folder and branch as shown. */
export type ChatMeta = {
	readonly fields?: Record<string, unknown>;
	readonly folder?: string;
	readonly branch?: string;
	/** The project the page last saw the chat listed under. */
	readonly projectId?: string;
	/** The chat moved to the cloud: this copy is a snapshot and the server holds the chat now. */
	readonly movedToCloud?: boolean;
	/** The turn that moved the chat is not wholly in the cloud yet: it starts after this item (null: first). Absent once sent. */
	readonly movedRest?: { readonly after: string | null };
	/** The chat began as a coding agent's session on this computer (its name): no route is known until the first turn here. */
	readonly importedFrom?: string;
	/** The person hid this imported chat (when): it stays here, unlisted, and the importer never brings it again. */
	readonly hiddenAt?: number;
	/** The person named this chat: no import, sync or automatic titling replaces the title. */
	readonly userTitle?: boolean;
	/**
	 * Brought in by the bulk import (not by continuing one session): the
	 * session's opaque key (so a second import never duplicates it) and when
	 * the session was last active (the sidebar orders by it, never by the
	 * import time).
	 */
	readonly bulkImport?: {
		readonly key: string;
		readonly originalUpdatedAt: number;
		/**
		 * Absent once the history is in. `pending`: listed, history not read yet;
		 * `missing`: the original could not be read (moved or deleted).
		 */
		readonly history?: "pending" | "missing";
		/**
		 * The moment the read of the history began: everything the original held
		 * by then is in this chat. The sync and the "newer" line compare with the
		 * later of this and `originalUpdatedAt` (the list can be older than the
		 * read), so a chat is never behind its own content.
		 */
		readonly readAt?: number;
		/**
		 * A second chat of the same session, made when the person asked ("Import
		 * as new chat"): its id is its own, and it never stands for the session
		 * when the sync decides what is new or removed.
		 */
		readonly copy?: true;
	};
	/**
	 * A turn ran this chat on this computer alone (local-only chats): the server
	 * holds no record of it, so its sends never go the server's way.
	 */
	readonly localOnly?: boolean;
	/** The project the person started a local-only chat in (kept for later; the server lists no such chat, so `projectId` stays unset). */
	readonly placedProject?: string;
	/** This is the side chat of that chat: shown beside it, never listed. */
	readonly sideOf?: string;
	/** The local-only turns this chat has run (the computer's own count: nothing is metered on the server). */
	readonly turnCount?: number;
	/** The model an imported session last used, as its source names it (shown on the row; never a route). */
	readonly model?: string;
	/** The model route and login revision of the chat's last turn (so a send after a restart continues it). */
	readonly route?: { readonly modelId: string; readonly revision: string };
	/** The model (its route id) the chat's agent moved itself to in the last turn; gone once another turn starts. */
	readonly nextModel?: string;
	/**
	 * The chat's git branch on this computer: decided once before its first
	 * turn and then only followed (src/domain/chat-branch.ts). A branch name
	 * holds no folder name, but like the rest of the meta it is sealed.
	 */
	readonly recordedBranch?: string;
	/** What the agent is told once at its next turn's start about a branch change a commit found. */
	readonly branchNote?: string;
};

/** A project of this computer (local-only mode): a folder the person works in, held by the app alone. */
export type LocalProject = {
	/** `local-` and 16 hex digits of the folder's key: stable, and never the name. */
	readonly id: string;
	/** The folder's own name. */
	readonly name: string;
	readonly folder: string;
	/** Whether the project has its computer Y² (the Super agent) here. */
	readonly y2: boolean;
	/** The id of the project's Y² chat on this computer (the same every time; the chat exists after its first message). */
	readonly y2ChatId: string;
	readonly createdAt: number;
	/** Its live Super agents, the primary (y2ChatId, unless archived) first; empty while its Y² is off. */
	readonly superAgents: readonly SuperAgent[];
	/** The ones the person archived: their chats are kept, nothing wakes them, and they can be restored. */
	readonly archivedSuperAgents: readonly SuperAgent[];
};

/** A project's archived Super agents, as its rows hold them. */
function archivedSuperAgentsOf(
	projectId: string,
	rows: readonly { readonly agent: SuperAgent; readonly state: number }[],
): SuperAgent[] {
	return rows
		.filter((row) => row.agent.projectId === projectId && row.state === 2)
		.map((row) => row.agent);
}

/** The id of a local project's Y² chat: a UUID made from the project id (a chat id is a UUID everywhere the page opens one). */
export function localY2ChatId(projectId: string): string {
	const hex = createHash("sha256").update(`y2|${projectId}`).digest("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** From this many chats on, their turns are counted in one pass instead of once per chat. */
const MANY_CHATS = 8;

/** Where an imported chat stands for the sync: its history, the original's time as of the last copy, and whether nothing was said to it here. */
export type ImportSyncInfo = {
	state: "pending" | "missing" | "ready";
	originalUpdatedAt: number;
	untouched: boolean;
};

export type ChatInfo = {
	readonly id: string;
	readonly state: string;
	readonly itemsRev: number;
	readonly itemCount: number;
	readonly incomplete: boolean;
	/** The local copy starts at the chat's first item (a chat begun before the store is read from the server). */
	readonly fromStart: boolean;
	readonly updatedAt: number;
	/** When its last stretch of work began (src/domain/work-stretch.ts); null before the first turn that recorded it. */
	readonly workStartedAt: number | null;
	readonly title: string | null;
	readonly meta: ChatMeta | null;
};

type ChatRow = {
	id: string;
	state: string;
	items_rev: number;
	incomplete: number;
	incomplete_reason: string | null;
	from_start: number;
	updated_at: number;
	work_started_at: number | null;
	title: Uint8Array | null;
	meta: Uint8Array | null;
	item_count: number;
};

export type CommandReceipt =
	| { readonly kind: "claimed" }
	| { readonly kind: "processing" }
	| { readonly kind: "done"; readonly response: AgentTaskToolResponse };

/** The quiet line that closes a turn the app was killed in (shown like "Stopped"). */
const INTERRUPTED_NOTICE =
	"Interrupted when ytimesy closed. Send a message to continue.";
const INTERRUPTED_ERROR =
	"This computer restarted while the command ran. It was not run again; ask for it again if it is still needed.";

/** The first item of an imported chat (src/local-sessions/import-items.ts writes the same id), so its history replaces the one line a listed session starts with. */
const IMPORT_HEADER_ID = "imp-0-header";
const hex = (buffer: Uint8Array) => Buffer.from(buffer).toString("hex");

/**
 * What an item's content hash is computed over. Phase 2: the computer stamps
 * a user message's `timing.completedAt` at its own settle and sends the SAME
 * settled items to the server, which keeps the stamp (turn-end.ts is
 * idempotent), so both sides hold one value and the stamp is compared too.
 * (Rows a phase 1 build wrote before this change may carry a stamp the server
 * overwrote; they compare unequal until rewritten, development only.)
 */
function comparable(item: unknown): unknown {
	return item;
}

function sqlText(value: unknown) {
	return typeof value === "string" ? value : String(value);
}

/** The newest tool calls a chat's first read looks through for open commands: a long chat is never opened whole. */
const OPEN_CARDS_SCANNED = 1_000;

/** What the Usage tab reads of a message or a switch of models. */
type UsageItem = {
	readonly kind: string;
	readonly apiUsage?: ApiTokenUsage;
	readonly queued?: boolean;
	readonly state?: string;
	readonly to?: { readonly key?: string };
	readonly usageBefore?: ApiTokenUsage;
};
type TokenCounts = Pick<
	LocalUsageRow,
	"inputTokens" | "outputTokens" | "cacheReadTokens"
>;
const NO_TOKENS: TokenCounts = {
	inputTokens: 0,
	outputTokens: 0,
	cacheReadTokens: 0,
};
/** Null when the route reported no usable count. */
const knownTokens = (usage: ApiTokenUsage | undefined): TokenCounts | null =>
	!usage || usage.inputTokens === null || usage.outputTokens === null
		? null
		: {
				inputTokens: usage.inputTokens,
				outputTokens: usage.outputTokens,
				cacheReadTokens: usage.cacheReadTokens ?? 0,
			};
const tokensSince = (now: TokenCounts, before: TokenCounts): TokenCounts => ({
	inputTokens: Math.max(0, now.inputTokens - before.inputTokens),
	outputTokens: Math.max(0, now.outputTokens - before.outputTokens),
	cacheReadTokens: Math.max(0, now.cacheReadTokens - before.cacheReadTokens),
});

export class ChatStore {
	private readonly db: DatabaseSync;
	private readonly sealer: Sealer;
	private readonly now: () => number;
	private readonly hook: StoreHook | undefined;
	private readonly directory: string;
	private readonly backupsKept: number;
	/** chat -> position -> content hash (hex): what the database holds, so an unchanged item is not written again. */
	private readonly itemHashes = new Map<string, Map<number, string>>();
	/** Cards of background commands without an end, by position, as of an item revision (openCommands). */
	private readonly openCards = new Map<
		string,
		{
			rev: number;
			readonly cards: Map<
				number,
				{
					readonly background: BackgroundCommandRecord;
					readonly itemId: string;
				}
			>;
		}
	>();
	private readonly messageHashes = new Map<string, Map<number, string>>();
	/** Items last written from this very object: progress skips them without hashing. */
	private readonly refs = new Map<string, Map<number, object>>();
	private readonly statements = new Map<string, StatementSync>();
	readonly info: OpenInfo;

	private constructor(
		directory: string,
		db: DatabaseSync,
		dataKey: Buffer,
		options: ChatStoreOptions,
		info: OpenInfo,
	) {
		this.directory = directory;
		this.db = db;
		this.sealer = new Sealer(dataKey);
		this.now = options.now ?? Date.now;
		this.hook = options.hook;
		this.backupsKept = options.backupsKept ?? 3;
		this.info = info;
	}

	/**
	 * Opens (or creates) the account's database in `directory`. A database that
	 * fails its integrity check is set aside and the newest backup restored; with
	 * no backup a fresh one is made, so a damaged file never blocks chats.
	 */
	static open(
		directory: string,
		dataKey: Buffer,
		options: ChatStoreOptions = {},
	): ChatStore {
		const file = path.join(directory, "chats.db");
		if (options.passive) {
			if (!fs.existsSync(file))
				throw new Error("There is no local chat store.");
			const db = ChatStore.connect(file);
			if (!ChatStore.healthy(db)) {
				db.close();
				throw new Error("The local chat store failed its integrity check.");
			}
			return new ChatStore(directory, db, dataKey, options, {});
		}
		fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
		let info: OpenInfo = {};
		// A schema damaged past reading throws at connect: that is a failed check too.
		let opened: DatabaseSync | null = null;
		try {
			opened = ChatStore.connect(file);
			if (!ChatStore.healthy(opened)) {
				opened.close();
				opened = null;
			}
		} catch {
			opened = null;
		}
		let db: DatabaseSync;
		if (opened) db = opened;
		else {
			const aside = `${file}.damaged-${Date.now()}`;
			for (const suffix of ["", "-wal", "-shm"])
				if (fs.existsSync(file + suffix))
					fs.renameSync(file + suffix, aside + suffix);
			const backup = ChatStore.backups(directory).at(-1);
			if (backup) {
				fs.copyFileSync(path.join(directory, "backups", backup), file);
				info = { setAside: aside, restoredFrom: backup };
			} else info = { setAside: aside };
			db = ChatStore.connect(file);
			if (!ChatStore.healthy(db)) {
				db.close();
				fs.rmSync(file, { force: true });
				db = ChatStore.connect(file);
			}
		}
		const store = new ChatStore(directory, db, dataKey, options, info);
		store.migrate();
		// No daily backup here: the first one is the caller's (`backup()`, after
		// the first chat is on screen). Copying a large store is seconds of work
		// before anything can be read.
		return store;
	}

	private static connect(file: string) {
		const db = new DatabaseSync(file);
		db.exec("pragma busy_timeout=5000");
		db.exec("pragma journal_mode=WAL");
		db.exec("pragma synchronous=NORMAL");
		db.exec("pragma fullfsync=1");
		db.exec("pragma checkpoint_fullfsync=1");
		db.exec("pragma wal_autocheckpoint=1000");
		db.exec("pragma foreign_keys=ON");
		return db;
	}

	/** The integrity check at open: SQLite's quick check (the full one is `integrity()`). */
	private static healthy(db: DatabaseSync) {
		try {
			const rows = db.prepare("pragma quick_check").all() as {
				quick_check: string;
			}[];
			return rows.length === 1 && rows[0]?.quick_check === "ok";
		} catch {
			return false;
		}
	}

	private static backups(directory: string) {
		try {
			return fs
				.readdirSync(path.join(directory, "backups"))
				.filter((name) => /^chats-\d{8}\.db$/.test(name))
				.sort();
		} catch {
			return [];
		}
	}

	private prepare(sql: string) {
		let statement = this.statements.get(sql);
		if (!statement) {
			statement = this.db.prepare(sql);
			this.statements.set(sql, statement);
		}
		return statement;
	}

	private migrate() {
		this.db.exec(
			"create table if not exists migrations (version integer primary key, applied_at integer not null)",
		);
		const current = Number(
			(
				this.db
					.prepare("select coalesce(max(version),0) v from migrations")
					.get() as { v: number }
			).v,
		);
		const pending = MIGRATIONS.filter(
			(migration) => migration.version > current,
		);
		if (!pending.length) return;
		// A database that holds anything is copied first (VACUUM INTO).
		if (current > 0) this.copyTo(`pre-migration-v${current}.db`);
		for (const migration of pending) {
			this.db.exec("begin immediate");
			try {
				this.db.exec(migration.sql);
				this.db
					.prepare("insert into migrations(version, applied_at) values(?,?)")
					.run(migration.version, this.now());
				this.db.exec(`pragma user_version=${migration.version}`);
				this.db.exec("commit");
			} catch (error) {
				this.db.exec("rollback");
				throw error;
			}
		}
	}

	private copyTo(name: string) {
		const target = path.join(this.directory, "backups", name);
		fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
		fs.rmSync(target, { force: true });
		this.db.exec(`vacuum into '${target.replace(/'/g, "''")}'`);
		return target;
	}

	/** One backup per day while the app runs, kept three, taken only from a database that passes its check. */
	backup() {
		const day = new Date(this.now())
			.toISOString()
			.slice(0, 10)
			.replace(/-/g, "");
		const name = `chats-${day}.db`;
		const existing = ChatStore.backups(this.directory);
		if (existing.includes(name) || !ChatStore.healthy(this.db)) return null;
		this.copyTo(name);
		const all = ChatStore.backups(this.directory);
		for (const old of all.slice(0, Math.max(0, all.length - this.backupsKept)))
			fs.rmSync(path.join(this.directory, "backups", old), { force: true });
		return name;
	}

	// ---- transactions ---------------------------------------------------------

	/**
	 * One write, one transaction. A durable write commits with FULL (the pragma
	 * cannot change inside a transaction, so it is set around it).
	 */
	private write<T>(name: string, durable: boolean, run: () => T): T {
		this.hook?.(`${name}:before`);
		if (durable) this.db.exec("pragma synchronous=FULL");
		this.db.exec("begin immediate");
		let result: T;
		try {
			result = run();
			this.hook?.(`${name}:mid`);
			this.db.exec("commit");
		} catch (error) {
			try {
				this.db.exec("rollback");
			} catch {
				// Already rolled back.
			}
			// What the caches say may not be what the database holds now.
			this.itemHashes.clear();
			this.messageHashes.clear();
			this.refs.clear();
			throw error;
		} finally {
			if (durable) this.db.exec("pragma synchronous=NORMAL");
		}
		this.hook?.(`${name}:after`);
		return result;
	}

	// ---- chats and turns --------------------------------------------------------

	private touchChat(chatId: string) {
		const now = this.now();
		this.prepare(
			"insert into chat(id, created_at, updated_at) values(?,?,?) on conflict(id) do update set updated_at=excluded.updated_at",
		).run(chatId, now, now);
	}

	private hashesOf(
		cache: Map<string, Map<number, string>>,
		chatId: string,
		table: "item" | "message",
	) {
		let hashes = cache.get(chatId);
		if (!hashes) {
			hashes = new Map();
			for (const row of this.prepare(
				`select position, hash from ${table} where chat_id=?`,
			).all(chatId) as { position: number; hash: Uint8Array }[])
				hashes.set(row.position, hex(row.hash));
			cache.set(chatId, hashes);
		}
		return hashes;
	}

	/** Where the first turn after this one starts (null: nothing was said after it). */
	private laterTurnAt(
		chatId: string,
		turnId: string,
		start: number,
	): number | null {
		return (
			this.prepare(
				"select min(position) p from item where chat_id=? and position>? and starts_turn=1 and item_id in (select first_item_id from turn where chat_id=? and id<>?)",
			).get(chatId, start, chatId, turnId) as { p: number | null }
		).p;
	}

	/**
	 * Writes a turn's items and messages as they stand (what the server was
	 * sent): the item rows from the turn's first item to the end, and the model
	 * messages from `messagesFrom`. Rows that did not change are not written
	 * again; rows past the new end are removed. A turn that writes after another
	 * one began (a replaced runner finishing it) keeps to its own rows: the
	 * later message, its answer and the model's history stay.
	 */
	private apply(
		chatId: string,
		turnId: string,
		input: {
			readonly fromId: string | null;
			readonly items: readonly SessionItem[];
			readonly messages?: readonly unknown[];
			readonly messagesFrom?: number;
			readonly trustRefs?: boolean;
		},
	) {
		this.touchChat(chatId);
		const itemHashes = this.hashesOf(this.itemHashes, chatId, "item");
		let refs = this.refs.get(chatId);
		if (!refs) {
			refs = new Map();
			this.refs.set(chatId, refs);
		}
		const start = (() => {
			const from = input.fromId ?? input.items[0]?.id ?? null;
			if (from === null) return null;
			const found = this.prepare(
				"select max(position) p from item where chat_id=? and item_id=?",
			).get(chatId, from) as { p: number | null };
			if (found.p !== null) return found.p;
			const last = this.prepare(
				"select coalesce(max(position)+1,0) n from item where chat_id=?",
			).get(chatId) as { n: number };
			return last.n;
		})();
		const later =
			start === null ? null : this.laterTurnAt(chatId, turnId, start);
		let revision: number | null = null;
		const nextRevision = () => {
			if (revision === null) {
				this.prepare("update chat set items_rev=items_rev+1 where id=?").run(
					chatId,
				);
				revision = Number(
					(
						this.prepare("select items_rev r from chat where id=?").get(
							chatId,
						) as { r: number }
					).r,
				);
			}
			return revision;
		};
		if (start !== null) {
			const put = this.prepare(
				"insert or replace into item(chat_id, position, item_id, kind, starts_turn, rev, hash, view_hash, body) values(?,?,?,?,?,?,?,?,?)",
			);
			input.items.forEach((item, index) => {
				const position = start + index;
				if (later !== null && position >= later) return;
				if (input.trustRefs && refs.get(position) === item) return;
				// `hash` sees every change (what is written); `view_hash` is what the
				// parity check compares (comparable()).
				const hash = this.sealer.hash(item);
				refs.set(position, item);
				if (itemHashes.get(position) === hex(hash)) return;
				put.run(
					chatId,
					position,
					String(item.id),
					String(item.kind),
					startsTurn(item) ? 1 : 0,
					nextRevision(),
					hash,
					this.sealer.hash(comparable(item)),
					this.sealer.seal(JSON.stringify(item), `item|${chatId}|${position}`),
				);
				itemHashes.set(position, hex(hash));
			});
			const end = start + input.items.length;
			const removed =
				later === null
					? this.prepare(
							"delete from item where chat_id=? and position>=?",
						).run(chatId, end).changes
					: 0;
			if (Number(removed)) {
				nextRevision();
				for (const position of [...itemHashes.keys()])
					if (position >= end) itemHashes.delete(position);
				for (const position of [...refs.keys()])
					if (position >= end) refs.delete(position);
			}
		}
		if (input.messages && later === null) {
			const messageHashes = this.hashesOf(
				this.messageHashes,
				chatId,
				"message",
			);
			const offset = input.messagesFrom ?? 0;
			const put = this.prepare(
				"insert or replace into message(chat_id, position, turn_id, hash, body) values(?,?,?,?,?)",
			);
			input.messages.forEach((message, index) => {
				const position = offset + index;
				const hash = this.sealer.hash(message);
				if (messageHashes.get(position) === hex(hash)) return;
				put.run(
					chatId,
					position,
					turnId,
					hash,
					this.sealer.seal(
						JSON.stringify(message),
						`message|${chatId}|${position}`,
					),
				);
				messageHashes.set(position, hex(hash));
			});
			const end = offset + input.messages.length;
			this.prepare("delete from message where chat_id=? and position>=?").run(
				chatId,
				end,
			);
			for (const position of [...messageHashes.keys()])
				if (position >= end) messageHashes.delete(position);
		}
	}

	/**
	 * The turn reached this computer (a message receipt): its row, the items and
	 * the model messages the server holds for it. Durable.
	 */
	receiveTurn(input: {
		readonly chatId: string;
		readonly turnId: string;
		readonly epoch: string;
		readonly fromId: string | null;
		readonly items: readonly SessionItem[];
		readonly messages: readonly unknown[];
		readonly messagesFrom: number;
		/** The model the turn runs on, kept with the turn for the Usage tab. */
		readonly modelId?: string;
	}) {
		this.write("receipt", true, () => {
			const existed = Boolean(
				this.prepare("select 1 x from chat where id=?").get(input.chatId),
			);
			this.apply(input.chatId, input.turnId, input);
			if (!existed) {
				// The copy is the whole chat only when this turn began it: no saved
				// messages before these, and the person's first message the only one.
				const users = input.messages.filter(
					(message) => (message as { role?: unknown })?.role === "user",
				).length;
				if (input.messagesFrom === 0 && users === 1)
					this.prepare("update chat set from_start=1 where id=?").run(
						input.chatId,
					);
			}
			this.nameChat(input.chatId, input.items);
			const workStartedAt = this.stretchStart(input);
			this.prepare(
				`insert into turn(id, chat_id, state, first_item_id, owner_epoch, started_at, model_id)
				 values(?,?,?,?,?,?,?)
				 on conflict(id) do update set state='running', owner_epoch=excluded.owner_epoch, first_item_id=excluded.first_item_id, run_attempts=run_attempts+1, ended_at=null`,
			).run(
				input.turnId,
				input.chatId,
				"running",
				input.fromId ?? input.items[0]?.id ?? null,
				input.epoch,
				this.now(),
				input.modelId ?? null,
			);
			this.prepare(
				"update chat set state='running', work_started_at=? where id=?",
			).run(workStartedAt, input.chatId);
		});
	}

	/** When the stretch of work this turn belongs to began: now, unless it goes on with one (continuesStretch). */
	private stretchStart(input: {
		readonly chatId: string;
		readonly turnId: string;
		readonly items: readonly SessionItem[];
	}): number {
		const chat = this.prepare(
			"select work_started_at s from chat where id=?",
		).get(input.chatId) as { s: number | null } | undefined;
		if (!chat?.s) return this.now();
		// The same turn run again (after a restart) is the same work.
		if (this.prepare("select 1 from turn where id=?").get(input.turnId))
			return Number(chat.s);
		const goesOn = continuesStretch({
			lastTurn: this.lastTurnState(input.chatId),
			opening: input.items.find((item) => item.kind === "userMessage"),
			helperRuns: Boolean(
				this.prepare(
					"select 1 from local_helper where root_id=? and running=1 limit 1",
				).get(input.chatId),
			),
			queued: Boolean(
				this.prepare("select 1 from queue where chat_id=? limit 1").get(
					input.chatId,
				),
			),
		});
		return goesOn ? Number(chat.s) : this.now();
	}

	/** Progress items: not durable on their own (a kill never loses them; power loss may lose the tail). */
	appendProgress(
		chatId: string,
		turnId: string,
		fromId: string | null,
		items: readonly SessionItem[],
	) {
		this.write("item-append", false, () =>
			this.apply(chatId, turnId, { fromId, items, trustRefs: true }),
		);
	}

	/** A step boundary: the turn's items and its model messages, in one durable transaction. */
	checkpoint(input: {
		readonly chatId: string;
		readonly turnId: string;
		readonly fromId: string | null;
		readonly items: readonly SessionItem[];
		readonly messages: readonly unknown[];
		readonly messagesFrom: number;
	}) {
		this.write("checkpoint", true, () =>
			this.apply(input.chatId, input.turnId, input),
		);
	}

	/** The turn's end: the last items (and messages when sent) and the turn and chat states, durable. */
	finalizeTurn(input: {
		readonly chatId: string;
		readonly turnId: string;
		readonly state: "completed" | "failed" | "cancelled";
		readonly fromId: string | null;
		readonly items: readonly SessionItem[];
		readonly messages?: readonly unknown[];
		readonly messagesFrom?: number;
	}) {
		this.write("finalize", true, () => {
			this.apply(input.chatId, input.turnId, input);
			this.prepare("update turn set state=?, ended_at=? where id=?").run(
				input.state,
				this.now(),
				input.turnId,
			);
			this.prepare("update chat set state=? where id=?").run(
				input.state === "failed" ? "failed" : "idle",
				input.chatId,
			);
		});
	}

	/**
	 * Rewrites one saved item in place, by its id (a background command's card
	 * when its exit is learnt between turns: local-background-wake.ts). False
	 * when the chat holds no such item. Durable.
	 */
	replaceItem(chatId: string, item: SessionItem): boolean {
		return this.write("item-replace", true, () => {
			const found = this.prepare(
				"select max(position) p from item where chat_id=? and item_id=?",
			).get(chatId, String(item.id)) as { p: number | null };
			if (found.p === null) return false;
			const position = Number(found.p);
			this.touchChat(chatId);
			this.prepare("update chat set items_rev=items_rev+1 where id=?").run(
				chatId,
			);
			const rev = Number(
				(
					this.prepare("select items_rev r from chat where id=?").get(
						chatId,
					) as { r: number }
				).r,
			);
			const hash = this.sealer.hash(item);
			this.prepare(
				"insert or replace into item(chat_id, position, item_id, kind, starts_turn, rev, hash, view_hash, body) values(?,?,?,?,?,?,?,?,?)",
			).run(
				chatId,
				position,
				String(item.id),
				String(item.kind),
				startsTurn(item) ? 1 : 0,
				rev,
				hash,
				this.sealer.hash(comparable(item)),
				this.sealer.seal(JSON.stringify(item), `item|${chatId}|${position}`),
			);
			this.hashesOf(this.itemHashes, chatId, "item").set(position, hex(hash));
			this.refs.get(chatId)?.set(position, item);
			return true;
		});
	}

	/** Marks a chat's local copy as incomplete (a write failed) or clears the mark (a later full write succeeded). */
	setIncomplete(chatId: string, reason: string | null) {
		this.write("flag", false, () => {
			this.touchChat(chatId);
			this.prepare(
				"update chat set incomplete=?, incomplete_reason=? where id=?",
			).run(reason ? 1 : 0, reason, chatId);
		});
	}

	// ---- local send (phase 2) --------------------------------------------------------

	/** A chat's state and whether its local copy is whole (null: no such chat). */
	sendState(chatId: string): { state: string; incomplete: boolean } | null {
		const row = this.prepare(
			"select state, incomplete from chat where id=?",
		).get(chatId) as { state: string; incomplete: number } | undefined;
		return row ? { state: row.state, incomplete: row.incomplete === 1 } : null;
	}

	/** The state of the chat's newest turn (null: none). */
	lastTurnState(chatId: string): string | null {
		const row = this.prepare(
			"select state from turn where chat_id=? order by started_at desc, rowid desc limit 1",
		).get(chatId) as { state: string } | undefined;
		return row?.state ?? null;
	}

	/**
	 * The server never held a send the computer started ahead of it (refused,
	 * or never answered): the turn's items, model messages and row go, and the
	 * chat is idle again with a newer revision, so a reader sees the message
	 * leave. Durable. A turn the chat went on from stays (its refusal is still
	 * shown): what was said after it was built on it.
	 */
	discardTurn(chatId: string, turnId: string) {
		this.write("discard", true, () => {
			const turn = this.prepare(
				"select first_item_id from turn where id=? and chat_id=?",
			).get(turnId, chatId) as { first_item_id: string | null } | undefined;
			if (!turn) return;
			const start = turn.first_item_id
				? (
						this.prepare(
							"select max(position) p from item where chat_id=? and item_id=?",
						).get(chatId, turn.first_item_id) as { p: number | null }
					).p
				: null;
			if (start !== null && this.laterTurnAt(chatId, turnId, start) !== null)
				return;
			if (start !== null)
				this.prepare("delete from item where chat_id=? and position>=?").run(
					chatId,
					start,
				);
			this.prepare("delete from message where chat_id=? and turn_id=?").run(
				chatId,
				turnId,
			);
			this.prepare("delete from turn where id=?").run(turnId);
			// A new chat whose first send was refused has nothing left: it goes
			// too, so a failed send never leaves an empty chat in the list.
			const left = this.prepare(
				"select (select count(*) from turn where chat_id=?) turns, (select count(*) from item where chat_id=?) items, (select count(*) from message where chat_id=?) messages",
			).get(chatId, chatId, chatId) as {
				turns: number;
				items: number;
				messages: number;
			};
			if (left.turns + left.items + left.messages === 0) {
				for (const table of [
					"tool_journal",
					"canvas",
					"parity",
					"chat",
				] as const)
					this.prepare(
						`delete from ${table} where ${table === "chat" ? "id" : "chat_id"}=?`,
					).run(chatId);
			} else
				this.prepare(
					"update chat set state='idle', items_rev=items_rev+1 where id=?",
				).run(chatId);
			this.itemHashes.delete(chatId);
			this.messageHashes.delete(chatId);
			this.refs.delete(chatId);
		});
	}

	/**
	 * A coding agent's session brought in as this chat's first, finished turn:
	 * its items (already redacted and capped by the caller), the model's
	 * history, the title and where it came from. The chat is whole from its
	 * start and idle, so the next message continues it like any local chat.
	 * Refuses a chat that already has anything. Durable.
	 */
	importHistory(input: {
		readonly chatId: string;
		readonly turnId: string;
		readonly items: readonly SessionItem[];
		readonly messages: readonly unknown[];
		readonly title: string | null;
		readonly source: string;
		readonly folder?: string;
	}) {
		this.write("import", true, () => {
			const existing = this.prepare(
				"select (select count(*) from item where chat_id=?) items, (select count(*) from turn where chat_id=?) turns",
			).get(input.chatId, input.chatId) as { items: number; turns: number };
			if (existing.items + existing.turns > 0)
				throw new Error("This chat already has history.");
			this.apply(input.chatId, input.turnId, {
				fromId: input.items[0]?.id ?? null,
				items: input.items,
				messages: input.messages,
				messagesFrom: 0,
			});
			this.prepare(
				`insert into turn(id, chat_id, state, first_item_id, owner_epoch, started_at, ended_at)
				 values(?,?,?,?,?,?,?)`,
			).run(
				input.turnId,
				input.chatId,
				"completed",
				input.items[0]?.id ?? null,
				"import",
				this.now(),
				this.now(),
			);
			this.prepare("update chat set state='idle', from_start=1 where id=?").run(
				input.chatId,
			);
			if (input.title)
				this.prepare("update chat set title=? where id=?").run(
					this.sealer.seal(
						sessionTitleFromText(input.title),
						`chat-title|${input.chatId}`,
					),
					input.chatId,
				);
		});
		this.setChatMeta(input.chatId, {
			importedFrom: input.source,
			...(input.folder ? { folder: input.folder } : {}),
		});
	}

	/**
	 * The first step of the bulk import: each session becomes a chat in the
	 * list (its title, folder and last-active time) with one line saying the
	 * history is on its way. The chat id comes from the session's key, so a
	 * session already here is left alone (a retry, a resume or a second import
	 * never duplicates it). One transaction for the whole batch. Returns how
	 * many were new.
	 */
	importStubs(
		inputs: readonly {
			readonly chatId: string;
			readonly sessionKey: string;
			readonly title: string | null;
			readonly source: string;
			readonly folder: string;
			readonly originalUpdatedAt: number;
		}[],
	): number {
		return this.write("import-stubs", true, () => {
			let added = 0;
			for (const input of inputs) {
				if (this.existingChats([input.chatId]).size > 0) continue;
				this.apply(input.chatId, "import", {
					fromId: IMPORT_HEADER_ID,
					items: [
						{
							kind: "notice",
							id: IMPORT_HEADER_ID,
							message: `Loading the history from ${input.source}...`,
						} as unknown as SessionItem,
					],
				});
				this.prepare(
					"update chat set state='idle', from_start=1 where id=?",
				).run(input.chatId);
				if (input.title)
					this.prepare("update chat set title=? where id=?").run(
						this.sealer.seal(
							sessionTitleFromText(input.title),
							`chat-title|${input.chatId}`,
						),
						input.chatId,
					);
				this.mergeMeta(input.chatId, {
					importedFrom: input.source,
					...(input.folder ? { folder: input.folder } : {}),
					bulkImport: {
						key: input.sessionKey,
						originalUpdatedAt: input.originalUpdatedAt,
						history: "pending",
					},
				});
				this.forgetCaches(input.chatId);
				added++;
			}
			return added;
		});
	}

	/**
	 * Move to computer for a local-only user (docs/design/local-only-chats.md,
	 * 4.6): a cloud chat's items become this computer's own chat, whole, in one
	 * transaction (a chat that cannot be written leaves nothing). It is an
	 * ordinary local chat: same id, its folder and branch, `localOnly`, no
	 * import tag. A chat this computer already holds is left as it is (false).
	 * The caller asks the server to delete its copy only after this returns true.
	 */
	adoptCloudChat(input: {
		readonly chatId: string;
		readonly title: string | null;
		readonly folder: string;
		readonly branch: string | null;
		readonly items: readonly SessionItem[];
	}): boolean {
		return this.write("adopt-cloud-chat", true, () => {
			if (this.existingChats([input.chatId]).size > 0) return false;
			this.apply(input.chatId, "move", {
				fromId: input.items[0]?.id ?? null,
				items: input.items,
			});
			this.prepare("update chat set state='idle', from_start=1 where id=?").run(
				input.chatId,
			);
			if (input.title)
				this.prepare("update chat set title=? where id=?").run(
					this.sealer.seal(
						sessionTitleFromText(input.title),
						`chat-title|${input.chatId}`,
					),
					input.chatId,
				);
			this.mergeMeta(input.chatId, {
				folder: input.folder,
				...(input.branch ? { branch: input.branch } : {}),
				localOnly: true,
			});
			this.forgetCaches(input.chatId);
			return true;
		});
	}

	/**
	 * Where each of these chats stands in the bulk import: `pending` (listed,
	 * history not read yet), `missing` (the original could not be read) or
	 * `ready`. A chat that is not an import, or not here, is left out.
	 */
	importStates(
		ids: readonly string[],
	): Record<string, "pending" | "missing" | "ready"> {
		const found: Record<string, "pending" | "missing" | "ready"> = {};
		const statement = this.prepare("select meta from chat where id=?");
		for (const id of ids) {
			const row = statement.get(id) as { meta: Uint8Array | null } | undefined;
			if (!row?.meta) continue;
			const meta = JSON.parse(
				this.sealer.open(row.meta, `chat-meta|${id}`),
			) as ChatMeta;
			if (!meta.bulkImport) continue;
			found[id] = meta.bulkImport.history ?? "ready";
		}
		return found;
	}

	/**
	 * What the automatic sync needs to know of each of these chats: where the
	 * import stands, when the original was last active as of the last copy, and
	 * whether the chat is still only the original's copy (nothing was said to it
	 * here: no turn of its own, no model route, no project the server lists it
	 * under). A chat that is not an import, or not here, is left out.
	 */
	importSyncInfo(ids: readonly string[]): Record<string, ImportSyncInfo> {
		const found: Record<string, ImportSyncInfo> = {};
		// Many chats (a whole session list): the turns are counted in one pass, not once per chat.
		const counts = ids.length > MANY_CHATS ? this.ownTurnCounts() : undefined;
		for (const id of ids) {
			const meta = this.importMetaOf(id);
			if (meta?.bulkImport) found[id] = this.syncInfoOf(id, meta, counts);
		}
		return found;
	}

	/** A chat's small record, for the import's own reads (counted by `onMetaRead`). */
	private importMetaOf(id: string): ChatMeta | undefined {
		const saved = this.prepare("select meta from chat where id=?").get(id) as
			| { meta: Uint8Array | null }
			| undefined;
		if (!saved?.meta) return undefined;
		for (const listener of this.metaReadListeners) listener();
		return JSON.parse(
			this.sealer.open(saved.meta, `chat-meta|${id}`),
		) as ChatMeta;
	}

	private readonly metaReadListeners = new Set<() => void>();
	/** Tests and measurements: told each time the import's reads open a chat's record. Returns how to stop. */
	onMetaRead(listener: () => void): () => void {
		this.metaReadListeners.add(listener);
		return () => {
			this.metaReadListeners.delete(listener);
		};
	}

	/** How many turns of its own (not the import's) each chat has: one pass over the turns. */
	private ownTurnCounts(): Map<string, number> {
		return new Map(
			(
				this.prepare(
					"select chat_id, count(*) n from turn where owner_epoch<>'import' group by chat_id",
				).all() as { chat_id: string; n: number }[]
			).map((row) => [row.chat_id, Number(row.n)]),
		);
	}

	private syncInfoOf(
		id: string,
		meta: ChatMeta,
		counts?: ReadonlyMap<string, number>,
	): ImportSyncInfo {
		const turns = counts
			? (counts.get(id) ?? 0)
			: Number(
					(
						this.prepare(
							"select count(*) n from turn where chat_id=? and owner_epoch<>'import'",
						).get(id) as { n: number }
					).n,
				);
		return {
			state: meta.bulkImport?.history ?? "ready",
			originalUpdatedAt: Math.max(
				meta.bulkImport?.originalUpdatedAt ?? 0,
				meta.bulkImport?.readAt ?? 0,
			),
			untouched: turns === 0 && !meta.route && !meta.projectId,
		};
	}

	/**
	 * The ids of the second chats, found once per open store (one look at
	 * every chat's small record) and added to as each is made: a later look
	 * reads only those chats. A chat never stops being a second chat.
	 */
	private copyIds: string[] | null = null;
	private secondChatIds(): readonly string[] {
		if (this.copyIds) return this.copyIds;
		const rows = this.prepare(
			"select id, meta from chat where meta is not null order by created_at, id",
		).all() as { id: string; meta: Uint8Array }[];
		this.copyIds = rows
			.filter(
				(row) =>
					(
						JSON.parse(
							this.sealer.open(row.meta, `chat-meta|${row.id}`),
						) as ChatMeta
					).bulkImport?.copy,
			)
			.map((row) => row.id);
		return this.copyIds;
	}

	/**
	 * The second chats ("Import as new chat") of each session that has any, by
	 * session key, as the sync sees a chat: `made` is the newest ever made
	 * (one the person put away is `hidden`: it still counts as brought in, and
	 * is never read again), `shown` the newest that is still listed. Reads
	 * only the second chats' records (see `secondChatIds`).
	 */
	importCopies(): Record<
		string,
		{
			made: ImportSyncInfo & { chatId: string; hidden: boolean };
			shown?: ImportSyncInfo & { chatId: string };
		}
	> {
		const found: ReturnType<ChatStore["importCopies"]> = {};
		const ids = this.secondChatIds();
		const counts = ids.length > MANY_CHATS ? this.ownTurnCounts() : undefined;
		// In the order they were made.
		for (const id of ids) {
			const meta = this.importMetaOf(id);
			if (!meta?.bulkImport?.copy) continue;
			const copy = { chatId: id, ...this.syncInfoOf(id, meta, counts) };
			const hidden = Boolean(meta.hiddenAt);
			const held = found[meta.bulkImport.key];
			// Of two as new as each other, the one made later.
			const newer = (than: ImportSyncInfo | undefined) =>
				!than || copy.originalUpdatedAt >= than.originalUpdatedAt;
			const made = newer(held?.made) ? { ...copy, hidden } : held?.made;
			const shown = !hidden && newer(held?.shown) ? copy : held?.shown;
			if (made)
				found[meta.bulkImport.key] = { made, ...(shown ? { shown } : {}) };
		}
		return found;
	}

	/**
	 * "Import as new chat": a second chat of a session whose own chat was
	 * continued here, holding the original's whole history as it is now. Its
	 * id is its own, so the session's own chat (and any earlier second chat)
	 * is not read, written or moved. One transaction: the chat is whole or not
	 * there. `exists`: a chat with this id is here already, and nothing is written.
	 */
	importCopy(input: {
		readonly chatId: string;
		readonly sessionKey: string;
		readonly turnId: string;
		readonly items: readonly SessionItem[];
		readonly messages: readonly unknown[];
		readonly title: string | null;
		readonly source: string;
		readonly folder: string;
		readonly model?: string;
		readonly originalUpdatedAt: number;
		readonly readAt?: number;
	}): "written" | "exists" {
		return this.write("import-copy", true, () => {
			if (this.existingChats([input.chatId]).size > 0) return "exists";
			// Known before the write, so the new one is added to what was found.
			const known = this.secondChatIds();
			this.writeImportedHistory(input);
			this.mergeMeta(input.chatId, {
				importedFrom: input.source,
				...(input.folder ? { folder: input.folder } : {}),
				bulkImport: {
					key: input.sessionKey,
					originalUpdatedAt: input.originalUpdatedAt,
					...(input.readAt ? { readAt: input.readAt } : {}),
					copy: true,
				},
				...(input.model ? { model: input.model } : {}),
			});
			this.forgetCaches(input.chatId);
			this.copyIds = [...known, input.chatId];
			return "written";
		});
	}

	/** A session's history as the chat's whole content: its items and messages, one finished import turn, idle, and the title unless the person named the chat. */
	private writeImportedHistory(input: {
		readonly chatId: string;
		readonly turnId: string;
		readonly items: readonly SessionItem[];
		readonly messages: readonly unknown[];
		readonly title: string | null;
	}) {
		this.apply(input.chatId, input.turnId, {
			fromId: input.items[0]?.id ?? IMPORT_HEADER_ID,
			items: input.items,
			messages: input.messages,
			messagesFrom: 0,
		});
		this.prepare("delete from turn where chat_id=?").run(input.chatId);
		this.prepare(
			`insert into turn(id, chat_id, state, first_item_id, owner_epoch, started_at, ended_at)
			 values(?,?,?,?,?,?,?)`,
		).run(
			input.turnId,
			input.chatId,
			"completed",
			input.items[0]?.id ?? null,
			"import",
			this.now(),
			this.now(),
		);
		this.prepare("update chat set state='idle', from_start=1 where id=?").run(
			input.chatId,
		);
		if (input.title && !this.metaOf(input.chatId)?.userTitle)
			this.prepare("update chat set title=? where id=?").run(
				this.sealer.seal(
					sessionTitleFromText(input.title),
					`chat-title|${input.chatId}`,
				),
				input.chatId,
			);
	}

	/**
	 * A chat that was never continued here, read again from its original that
	 * grew: the history is written over the old one in place (rows that did not
	 * change are not rewritten), the chat id, its pin and its place stay.
	 * `continued`: the person said something here, so the copy is theirs and
	 * stays as it is. `unchanged`: nothing newer than the last copy. Not durable
	 * (a refresh lost to a crash is read again, the file is still newer).
	 */
	refreshImport(input: {
		readonly chatId: string;
		readonly turnId: string;
		readonly items: readonly SessionItem[];
		readonly messages: readonly unknown[];
		readonly title: string | null;
		readonly model?: string;
		readonly originalUpdatedAt: number;
		readonly readAt?: number;
	}): "written" | "unchanged" | "continued" | "absent" {
		return this.write("import-refresh", false, () => {
			const info = this.importSyncInfo([input.chatId])[input.chatId];
			if (!info) return "absent";
			if (!info.untouched) return "continued";
			if (info.state !== "ready") return "unchanged";
			if (input.originalUpdatedAt <= info.originalUpdatedAt) return "unchanged";
			this.writeImportedHistory(input);
			const current = this.metaOf(input.chatId);
			if (current?.bulkImport)
				this.mergeMeta(input.chatId, {
					bulkImport: {
						...current.bulkImport,
						originalUpdatedAt: input.originalUpdatedAt,
						...(input.readAt ? { readAt: input.readAt } : {}),
					},
					...(input.model ? { model: input.model } : {}),
				});
			this.forgetCaches(input.chatId);
			return "written";
		});
	}

	/**
	 * The second step: a listed session's history, in place of the one line
	 * (the chat is whole from its start and idle, so the next message
	 * continues it like any local chat). `absent` when the chat is not here
	 * (deleted meanwhile), `exists` when its history is already in. Not
	 * durable: a history lost to a crash is read again.
	 */
	hydrateImport(input: {
		readonly chatId: string;
		readonly turnId: string;
		readonly items: readonly SessionItem[];
		readonly messages: readonly unknown[];
		readonly title: string | null;
		readonly model?: string;
		readonly readAt?: number;
	}): "written" | "exists" | "absent" {
		return this.write("import-history", false, () => {
			const state = this.importStates([input.chatId])[input.chatId];
			if (state === undefined) return "absent";
			if (state === "ready") return "exists";
			this.writeImportedHistory(input);
			const current = this.metaOf(input.chatId);
			if (current?.bulkImport) {
				const { history: _pending, ...rest } = current.bulkImport;
				this.mergeMeta(input.chatId, {
					bulkImport: {
						...rest,
						...(input.readAt ? { readAt: input.readAt } : {}),
					},
					...(input.model ? { model: input.model } : {}),
				});
			}
			this.forgetCaches(input.chatId);
			return "written";
		});
	}

	/** What the write caches hold of a chat that is not being worked on (imports write hundreds; none should stay resident). */
	private forgetCaches(chatId: string) {
		this.itemHashes.delete(chatId);
		this.messageHashes.delete(chatId);
		this.refs.delete(chatId);
	}

	/** The original of a listed session could not be read: the chat says so, and a later run tries again. */
	markImportMissing(chatId: string) {
		this.write("import-missing", false, () => {
			const current = this.metaOf(chatId);
			if (!current?.bulkImport || current.bulkImport.history === undefined)
				return;
			this.apply(chatId, "import", {
				fromId: IMPORT_HEADER_ID,
				items: [
					{
						kind: "notice",
						id: IMPORT_HEADER_ID,
						message:
							"The history could not be read. The original session may have been moved or deleted.",
					} as unknown as SessionItem,
				],
			});
			this.mergeMeta(chatId, {
				bulkImport: { ...current.bulkImport, history: "missing" },
			});
			this.forgetCaches(chatId);
		});
	}

	/** Which of these chat ids the store holds. */
	existingChats(ids: readonly string[]): Set<string> {
		const found = new Set<string>();
		const statement = this.prepare("select 1 as there from chat where id=?");
		for (const id of ids) if (statement.get(id)) found.add(id);
		return found;
	}

	// ---- reads --------------------------------------------------------------------

	chats(): ChatSummary[] {
		return (
			this.prepare(
				"select id, state, items_rev, incomplete, incomplete_reason, updated_at from chat order by updated_at desc",
			).all() as {
				id: string;
				state: string;
				items_rev: number;
				incomplete: number;
				incomplete_reason: string | null;
				updated_at: number;
			}[]
		).map((row) => ({
			id: row.id,
			state: row.state,
			itemsRev: Number(row.items_rev),
			incomplete: row.incomplete === 1,
			incompleteReason: row.incomplete_reason,
			updatedAt: Number(row.updated_at),
		}));
	}

	/** Item rows without decrypting anything. */
	itemSummaries(chatId: string): ItemSummary[] {
		return (
			this.prepare(
				"select position, item_id, kind, rev, view_hash as hash from item where chat_id=? order by position",
			).all(chatId) as {
				position: number;
				item_id: string | null;
				kind: string | null;
				rev: number;
				hash: Uint8Array;
			}[]
		).map((row) => ({
			position: Number(row.position),
			itemId: row.item_id,
			kind: row.kind,
			rev: Number(row.rev),
			hash: hex(row.hash),
		}));
	}

	/** The chat's items, decrypted (throws if any record fails its tag). */
	items(
		chatId: string,
	): { position: number; rev: number; item: SessionItem }[] {
		return (
			this.prepare(
				"select position, rev, body from item where chat_id=? order by position",
			).all(chatId) as { position: number; rev: number; body: Uint8Array }[]
		).map((row) => ({
			position: Number(row.position),
			rev: Number(row.rev),
			item: JSON.parse(
				this.sealer.open(row.body, `item|${chatId}|${row.position}`),
			) as SessionItem,
		}));
	}

	messages(chatId: string): { position: number; message: unknown }[] {
		return (
			this.prepare(
				"select position, body from message where chat_id=? order by position",
			).all(chatId) as { position: number; body: Uint8Array }[]
		).map((row) => ({
			position: Number(row.position),
			message: JSON.parse(
				this.sealer.open(row.body, `message|${chatId}|${row.position}`),
			),
		}));
	}

	/** Keyed hash of a value, as the item rows record theirs (what the parity check compares with). */
	hashOf(value: unknown) {
		return hex(this.sealer.hash(comparable(value)));
	}

	turns(): {
		id: string;
		chatId: string;
		state: string;
		runAttempts: number;
	}[] {
		return (
			this.prepare(
				"select id, chat_id, state, run_attempts from turn order by started_at",
			).all() as {
				id: string;
				chat_id: string;
				state: string;
				run_attempts: number;
			}[]
		).map((row) => ({
			id: row.id,
			chatId: row.chat_id,
			state: row.state,
			runAttempts: Number(row.run_attempts),
		}));
	}

	/**
	 * The tokens of the turns that ran on this computer alone (local-only chats:
	 * the server holds no record of them), summed per UTC day and model for the
	 * Usage tab. A chat the server holds (a computer chat registered with it, or
	 * one moved to the cloud) is left out: the server's usage already counts it.
	 * Each turn counts under the model it ran on (kept with the turn); a turn from
	 * before that was kept uses the chat's last route. A turn that switched models
	 * midway counts once, under the model that ended it, and each model gets its
	 * own tokens. A turn with no counts is "unknown".
	 */
	localOnlyUsage(): LocalUsageRow[] {
		const sums = new Map<string, LocalUsageRow>();
		for (const chat of this.chatInfos()) {
			const meta = chat.meta;
			if (!meta?.localOnly || meta.movedToCloud) continue;
			const modelId = meta.route?.modelId ?? "unknown";
			const turns = (
				this.prepare(
					"select first_item_id, started_at, model_id, state from turn where chat_id=? and first_item_id is not null and id not like 'import%' order by started_at",
				).all(chat.id) as {
					first_item_id: string;
					started_at: number;
					model_id: string | null;
					state: string;
				}[]
			)
				.map((turn) => ({
					position: this.positionOfItem(chat.id, turn.first_item_id),
					startedAt: Number(turn.started_at),
					modelId: turn.model_id,
					running: turn.state === "running",
				}))
				.filter(
					(
						turn,
					): turn is {
						position: number;
						startedAt: number;
						modelId: string | null;
						running: boolean;
					} => turn.position !== null,
				);
			const rows = this.prepare(
				"select position, body from item where chat_id=? and kind in ('userMessage','modelSwitch') order by position",
			).all(chat.id) as { position: number; body: Uint8Array }[];
			const read = rows.map((row) => ({
				position: row.position,
				item: JSON.parse(
					this.sealer.open(row.body, `item|${chat.id}|${row.position}`),
				) as UsageItem,
			}));
			/** The model a running turn moved to, by the turn's place. */
			const movedTo = new Map<number, string>();
			for (const [index, { position, item }] of read.entries()) {
				if (item.kind !== "userMessage") continue;
				const turn = turns.filter((t) => t.position <= position).at(-1);
				const place = turn?.position ?? -1;
				// The turn's own model; turns from before it was kept use the chat's last route.
				let model = movedTo.get(place) ?? turn?.modelId ?? modelId;
				const day = new Date(turn?.startedAt ?? chat.updatedAt)
					.toISOString()
					.slice(0, 10);
				const add = (used: Partial<Omit<LocalUsageRow, "day" | "modelId">>) => {
					const key = `${day}|${model}`;
					const sum = sums.get(key);
					sums.set(key, {
						day,
						modelId: model,
						turns: (sum?.turns ?? 0) + (used.turns ?? 0),
						unknownTurns: (sum?.unknownTurns ?? 0) + (used.unknownTurns ?? 0),
						inputTokens: (sum?.inputTokens ?? 0) + (used.inputTokens ?? 0),
						outputTokens: (sum?.outputTokens ?? 0) + (used.outputTokens ?? 0),
						cacheReadTokens:
							(sum?.cacheReadTokens ?? 0) + (used.cacheReadTokens ?? 0),
					});
				};
				const total = knownTokens(item.apiUsage);
				// Each switch says what the turn had used by then: that part is the earlier model's.
				let counted = NO_TOKENS;
				for (const { item: next } of read.slice(index + 1)) {
					if (next.kind === "userMessage") break;
					if (next.state !== "switched" || !next.to?.key) continue;
					const before = total && knownTokens(next.usageBefore);
					if (before) {
						const part = tokensSince(before, counted);
						if (part.inputTokens || part.outputTokens) add(part);
						counted = before;
					}
					model = next.to.key.slice(next.to.key.indexOf("|") + 1);
					movedTo.set(place, model);
				}
				// A message with no usage is a turn only when one ran here from it
				// (not an imported session's history, not a message still queued): a
				// route that reports no token count still ran a turn. One still running
				// has no count yet: it is counted once it ends.
				if (
					!item.apiUsage &&
					(item.queued || turn?.position !== position || turn.running)
				)
					continue;
				add({
					turns: 1,
					unknownTurns: total ? 0 : 1,
					...(total ? tokensSince(total, counted) : {}),
				});
			}
		}
		return [...sums.values()].sort((a, b) => a.day.localeCompare(b.day));
	}

	// ---- phase 2: what the page reads ---------------------------------------------

	/** The chat's title from its first message, when it has none yet (the server's own rule). */
	private nameChat(chatId: string, items: readonly SessionItem[]) {
		const has = this.prepare("select title from chat where id=?").get(chatId) as
			| { title: Uint8Array | null }
			| undefined;
		if (!has || has.title) return;
		const first = items.find((item) => item.kind === "userMessage") as
			| { text?: string }
			| undefined;
		if (!first) return;
		this.prepare("update chat set title=? where id=?").run(
			this.sealer.seal(
				sessionTitleFromText(first.text ?? ""),
				`chat-title|${chatId}`,
			),
			chatId,
		);
	}

	/**
	 * The person's own title for a chat (sealed like every title). It is marked
	 * so imports and automatic titling never replace it. Null (nothing changes)
	 * for an empty title or a chat this computer does not hold; else the title kept.
	 */
	renameChat(chatId: string, title: unknown): string | null {
		const next = normalizeChatTitle(title);
		if (!next) return null;
		return this.write("rename", true, () => {
			if (!this.prepare("select 1 as there from chat where id=?").get(chatId))
				return null;
			this.prepare("update chat set title=? where id=?").run(
				this.sealer.seal(next, `chat-title|${chatId}`),
				chatId,
			);
			this.mergeMeta(chatId, { userTitle: true });
			return next;
		});
	}

	/** One chat's row for the page: null when this computer holds no copy. */
	chatInfo(chatId: string): ChatInfo | null {
		const row = this.prepare(
			`select c.id, c.state, c.items_rev, c.incomplete, c.incomplete_reason, c.from_start, c.updated_at, c.work_started_at, c.title, c.meta,
			 (select coalesce(max(position)+1,0) from item where chat_id=c.id) as item_count
			 from chat c where c.id=?`,
		).get(chatId) as ChatRow | undefined;
		return row ? this.toInfo(row) : null;
	}

	/** Every chat's row (the sidebar's local titles and the complete flags). */
	chatInfos(): ChatInfo[] {
		return (
			this.prepare(
				`select c.id, c.state, c.items_rev, c.incomplete, c.incomplete_reason, c.from_start, c.updated_at, c.work_started_at, c.title, c.meta,
				 (select coalesce(max(position)+1,0) from item where chat_id=c.id) as item_count
				 from chat c order by c.updated_at desc`,
			).all() as ChatRow[]
		).map((row) => this.toInfo(row));
	}

	private toInfo(row: ChatRow): ChatInfo {
		return {
			id: row.id,
			state: row.state,
			itemsRev: Number(row.items_rev),
			itemCount: Number(row.item_count),
			incomplete: row.incomplete === 1,
			fromStart: row.from_start === 1,
			updatedAt: Number(row.updated_at),
			workStartedAt:
				row.work_started_at === null ? null : Number(row.work_started_at),
			title: row.title
				? this.sealer.open(row.title, `chat-title|${row.id}`)
				: null,
			meta: row.meta
				? (JSON.parse(
						this.sealer.open(row.meta, `chat-meta|${row.id}`),
					) as ChatMeta)
				: null,
		};
	}

	/**
	 * Archives (or brings back) a chat this computer holds: an import, a chat
	 * that ran here, one with no meta. Kept, not deleted: it leaves the lists,
	 * and the importer still finds it here, so a later import or sync never
	 * lists it again. False for a chat moved to the cloud (the cloud's list
	 * holds it) or one not here.
	 */
	hideChat(chatId: string, hidden: boolean): boolean {
		if (!this.chatInfo(chatId)) return false;
		if (this.metaOf(chatId)?.movedToCloud) return false;
		this.write("meta", false, () =>
			this.mergeMeta(chatId, { hiddenAt: hidden ? this.now() : undefined }),
		);
		return true;
	}

	/** The projects of this computer (local-only mode), newest first. */
	localProjects(): LocalProject[] {
		const rows = this.prepare(
			"select id, created_at, y2, body from local_project order by created_at desc, id",
		).all() as {
			id: string;
			created_at: number;
			y2: number;
			body: Uint8Array;
		}[];
		const agents = this.superAgentRows();
		return rows.map((row) => {
			const body = JSON.parse(
				this.sealer.open(row.body, `local-project|${row.id}`),
			) as { name: string; folder: string };
			return {
				id: row.id,
				name: body.name,
				folder: body.folder,
				y2: row.y2 === 1,
				y2ChatId: localY2ChatId(row.id),
				createdAt: row.created_at,
				superAgents: row.y2 === 1 ? this.superAgentsOf(row.id, agents) : [],
				archivedSuperAgents:
					row.y2 === 1 ? archivedSuperAgentsOf(row.id, agents) : [],
			};
		});
	}

	/** Every Super agent row (named primaries, added ones), removed ones too. */
	private superAgentRows() {
		return (
			this.prepare(
				"select id, project_id, rank, ask_first, removed, body from local_super_agent order by rank, created_at, id",
			).all() as {
				id: string;
				project_id: string;
				rank: number;
				ask_first: number;
				removed: number;
				body: Uint8Array;
			}[]
		).map((row) => {
			const body = JSON.parse(
				this.sealer.open(row.body, `local-super-agent|${row.id}`),
			) as { name: string | null; role: string | null };
			return {
				agent: {
					id: row.id,
					projectId: row.project_id,
					name: body.name,
					role: body.role,
					rank: row.rank,
					askFirst: row.ask_first === 1,
				} satisfies SuperAgent,
				// 0 live, 1 removed for good, 2 archived (restorable).
				state: row.removed,
				removed: row.removed !== 0,
			};
		});
	}

	/** A project's live Super agents: the primary (named or not, unless archived) first. */
	private superAgentsOf(
		projectId: string,
		rows: ReturnType<ChatStore["superAgentRows"]>,
	): SuperAgent[] {
		const primaryId = localY2ChatId(projectId);
		const own = rows.filter((row) => row.agent.projectId === projectId);
		const saved = own.find((row) => row.agent.id === primaryId);
		const primary = saved?.agent ?? {
			id: primaryId,
			projectId,
			name: null,
			role: null,
			rank: 0,
			askFirst: false,
		};
		return orderedSuperAgents([
			// Archived by the person: none stands in for it.
			...(saved?.state === 2 ? [] : [{ ...primary, rank: 0 }]),
			...own
				.filter((row) => row.state === 0 && row.agent.id !== primaryId)
				.map((row) => row.agent),
		]);
	}

	/** Chat ids of Super agents that were removed: never listed again. */
	removedSuperAgentIds(): ReadonlySet<string> {
		return new Set(
			this.superAgentRows()
				.filter((row) => row.removed)
				.map((row) => row.agent.id),
		);
	}

	private writeSuperAgent(agent: SuperAgent) {
		const body = this.sealer.seal(
			JSON.stringify({ name: agent.name, role: agent.role }),
			`local-super-agent|${agent.id}`,
		);
		this.write("super-agent", false, () =>
			this.prepare(
				`insert into local_super_agent(id, project_id, rank, ask_first, removed, created_at, body) values(?,?,?,?,0,?,?)
				 on conflict(id) do update set rank=excluded.rank, ask_first=excluded.ask_first, body=excluded.body`,
			).run(
				agent.id,
				agent.projectId,
				agent.rank,
				agent.askFirst ? 1 : 0,
				this.now(),
				body,
			),
		);
	}

	private superAgent(id: string) {
		for (const project of this.localProjects()) {
			const agent = project.superAgents.find((entry) => entry.id === id);
			if (agent) return agent;
		}
		return null;
	}

	/** A new Super agent of a project with its own chat; throws when the project has no Super agent or is full. */
	addLocalSuperAgent(
		projectId: string,
		input: { readonly name: string; readonly role?: string },
	): SuperAgent {
		const project = this.localProjects().find(
			(entry) => entry.id === projectId,
		);
		if (!project?.y2) throw new Error("This project has no Super agent.");
		if (project.superAgents.length >= SUPER_AGENTS_PER_PROJECT)
			throw new Error(
				`A project has at most ${SUPER_AGENTS_PER_PROJECT} Super agents.`,
			);
		const agent: SuperAgent = {
			id: randomUUID(),
			projectId,
			name: input.name,
			role: input.role || null,
			rank: nextSuperAgentRank(project.superAgents),
			askFirst: false,
		};
		this.writeSuperAgent(agent);
		return agent;
	}

	/** Renames a Super agent, changes its role (empty clears it) or its ask-first switch. False for an unknown id. */
	updateLocalSuperAgent(
		id: string,
		patch: {
			readonly name?: string;
			readonly role?: string;
			readonly askFirst?: boolean;
		},
	): boolean {
		const agent = this.superAgent(id);
		if (!agent) return false;
		this.writeSuperAgent({
			...agent,
			...(patch.name !== undefined ? { name: patch.name || null } : {}),
			...(patch.role !== undefined ? { role: patch.role || null } : {}),
			...(patch.askFirst !== undefined ? { askFirst: patch.askFirst } : {}),
		});
		return true;
	}

	/** Moves an added Super agent up or down among the added ones. */
	moveLocalSuperAgent(id: string, direction: "up" | "down"): boolean {
		const agent = this.superAgent(id);
		if (!agent) return false;
		const project = this.localProjects().find(
			(entry) => entry.id === agent.projectId,
		);
		const changes = moveSuperAgent(project?.superAgents ?? [], id, direction);
		if (!changes.length) return false;
		this.write("super-agent", false, () => {
			for (const change of changes)
				this.prepare("update local_super_agent set rank=? where id=?").run(
					change.rank,
					change.id,
				);
		});
		return true;
	}

	/**
	 * Archives a Super agent, the project's first one too: its row and chat
	 * leave the lists, its wakes stop, no new one is made, and it can be
	 * restored. False for an unknown, archived or removed one.
	 */
	archiveLocalSuperAgent(id: string): boolean {
		const agent = this.superAgent(id);
		if (!agent) return false;
		// A first one that was never named has no row yet to note it on.
		if (agent.rank <= 0) this.writeSuperAgent(agent);
		return this.write(
			"super-agent",
			false,
			() =>
				this.prepare(
					"update local_super_agent set removed=2 where id=? and removed=0",
				).run(id).changes > 0,
		);
	}

	/** Brings an archived Super agent back; its project's id, or null when it is not archived (or the project is full). */
	restoreLocalSuperAgent(id: string): string | null {
		const row = this.superAgentRows().find(
			(entry) => entry.agent.id === id && entry.state === 2,
		);
		if (!row) return null;
		const project = this.localProjects().find(
			(entry) => entry.id === row.agent.projectId,
		);
		if (!project?.y2 || project.superAgents.length >= SUPER_AGENTS_PER_PROJECT)
			return null;
		this.write("super-agent", false, () =>
			this.prepare(
				"update local_super_agent set removed=0 where id=? and removed=2",
			).run(id),
		);
		return row.agent.projectId;
	}

	/** Removes an added Super agent (never the primary): its chat is never listed again. */
	removeLocalSuperAgent(id: string): boolean {
		const agent = this.superAgent(id);
		if (!agent || agent.rank <= 0) return false;
		return this.write(
			"super-agent",
			false,
			() =>
				this.prepare(
					"update local_super_agent set removed=1 where id=? and rank>0 and removed=0",
				).run(id).changes > 0,
		);
	}

	/** The project a chat is the computer Y² of (null for any other chat, and for a project whose Y² is off). */
	localY2Project(chatId: string): LocalProject | null {
		return (
			this.localProjects().find(
				(project) =>
					project.y2 &&
					project.superAgents.some((agent) => agent.id === chatId),
			) ?? null
		);
	}

	/** Makes (or finds) the project of a folder. The same folder, spelled any way, is the same project. */
	addLocalProject(
		folder: string,
		options: { readonly y2?: boolean } = {},
	): LocalProject {
		// Made by a chat's first message (not by choosing the folder): no Super
		// agent unless asked for, so the chat is the only new entry in the list.
		const y2 = options.y2 !== false;
		const key = folderKey(folder);
		const id = `local-${createHash("sha256").update(key).digest("hex").slice(0, 16)}`;
		const existing = this.localProjects().find((project) => project.id === id);
		if (existing) return existing;
		const trimmed = folder.replace(/[\\/]+$/, "");
		const name = trimmed.split(/[\\/]/).pop() || trimmed;
		const createdAt = this.now();
		const body = this.sealer.seal(
			JSON.stringify({ name, folder: trimmed }),
			`local-project|${id}`,
		);
		this.write("local-project", false, () =>
			this.prepare(
				"insert into local_project(id, created_at, y2, body) values(?,?,?,?)",
			).run(id, createdAt, y2 ? 1 : 0, body),
		);
		// Taken off this computer and added anew: it starts with its Super agent.
		this.write("super-agent", false, () =>
			this.prepare(
				"update local_super_agent set removed=0 where id=? and removed=2",
			).run(localY2ChatId(id)),
		);
		return {
			id,
			name,
			folder: trimmed,
			y2,
			y2ChatId: localY2ChatId(id),
			createdAt,
			superAgents: y2 ? this.superAgentsOf(id, this.superAgentRows()) : [],
			archivedSuperAgents: y2
				? archivedSuperAgentsOf(id, this.superAgentRows())
				: [],
		};
	}

	/** Takes a project off this computer (its chats stay; they are listed by their folder). */
	removeLocalProject(id: string): boolean {
		return this.write(
			"local-project",
			false,
			() =>
				this.prepare("delete from local_project where id=?").run(id).changes >
				0,
		);
	}

	/** Gives the project its computer Y² or takes it away. False for an id that is not here. */
	setLocalProjectY2(id: string, on: boolean): boolean {
		return this.write(
			"local-project",
			false,
			() =>
				this.prepare("update local_project set y2=? where id=?").run(
					on ? 1 : 0,
					id,
				).changes > 0,
		);
	}

	// ---- helpers (chats that stay on this computer) ---------------------------------

	/** Keeps a helper's record (sealed). The helper's chat rows are the turn's own writes. */
	putHelper(record: LocalHelperRecord) {
		const body = this.sealer.seal(
			JSON.stringify(record),
			`local-helper|${record.id}`,
		);
		this.write("helper", false, () =>
			this.prepare(
				`insert into local_helper(id, root_id, parent_id, running, created_at, body) values(?,?,?,?,?,?)
				 on conflict(id) do update set running=excluded.running, body=excluded.body`,
			).run(
				record.id,
				record.rootId,
				record.parentId,
				record.turnStatus === "running" ? 1 : 0,
				Date.parse(record.createdAt) || this.now(),
				body,
			),
		);
	}

	private helperOf(row: { id: string; body: Uint8Array }): LocalHelperRecord {
		return JSON.parse(
			this.sealer.open(row.body, `local-helper|${row.id}`),
		) as LocalHelperRecord;
	}

	getHelper(id: string): LocalHelperRecord | null {
		const row = this.prepare(
			"select id, body from local_helper where id=?",
		).get(id) as { id: string; body: Uint8Array } | undefined;
		return row ? this.helperOf(row) : null;
	}

	/** Every helper below a root chat, oldest first. */
	helpersOfRoot(rootId: string): LocalHelperRecord[] {
		return (
			this.prepare(
				"select id, body from local_helper where root_id=? order by created_at, id",
			).all(rootId) as { id: string; body: Uint8Array }[]
		).map((row) => this.helperOf(row));
	}

	/** Every helper (the lists hide them, the agent panel and the Super agent read them). */
	allHelpers(): LocalHelperRecord[] {
		return (
			this.prepare(
				"select id, body from local_helper order by created_at, id",
			).all() as { id: string; body: Uint8Array }[]
		).map((row) => this.helperOf(row));
	}

	/** Helpers whose turn was running when the last launch ended. */
	runningHelpers(): LocalHelperRecord[] {
		return (
			this.prepare(
				"select id, body from local_helper where running=1",
			).all() as {
				id: string;
				body: Uint8Array;
			}[]
		).map((row) => this.helperOf(row));
	}

	helperIds(): Set<string> {
		return new Set(
			(
				this.prepare("select id from local_helper").all() as { id: string }[]
			).map((row) => row.id),
		);
	}

	/** Merges display fields the page learned (the server's view fields, folder, branch) into the chat's sealed meta. */
	setChatMeta(chatId: string, patch: Partial<ChatMeta>) {
		this.write("meta", false, () => this.mergeMeta(chatId, patch));
	}

	private metaOf(chatId: string): ChatMeta | null {
		const row = this.prepare("select meta from chat where id=?").get(chatId) as
			| { meta: Uint8Array | null }
			| undefined;
		return row?.meta
			? (JSON.parse(
					this.sealer.open(row.meta, `chat-meta|${chatId}`),
				) as ChatMeta)
			: null;
	}

	/** Inside a transaction: the merge `setChatMeta` does. */
	private mergeMeta(chatId: string, patch: Partial<ChatMeta>) {
		const row = this.prepare("select 1 as there from chat where id=?").get(
			chatId,
		);
		if (!row) return;
		const next = { ...(this.metaOf(chatId) ?? {}), ...patch };
		this.prepare("update chat set meta=? where id=?").run(
			this.sealer.seal(JSON.stringify(next), `chat-meta|${chatId}`),
			chatId,
		);
	}

	// ---- sends the server does not hold yet -----------------------------------------

	/**
	 * What the server is told of a folder instead of its path: `folder:` and 96
	 * bits of a keyed hash made with a key that never leaves this computer, so
	 * the server can neither read nor guess the path (local-first phase 3).
	 */
	folderId(path: string) {
		return `folder:${this.sealer.hash({ folder: path }).toString("hex").slice(0, 24)}`;
	}

	/** Keeps a started send whose registration is unanswered (replaces the same turn). Durable. */
	outboxPut(entry: OutboxEntry) {
		this.write("outbox-put", true, () => {
			this.prepare(
				"insert into outbox(turn_id, chat_id, created_at, body) values(?,?,?,?) on conflict(turn_id) do update set body=excluded.body",
			).run(
				entry.turnId,
				entry.chatId,
				this.now(),
				this.sealer.seal(JSON.stringify(entry), `outbox|${entry.turnId}`),
			);
		});
	}

	outboxRemove(turnId: string) {
		this.write("outbox-remove", true, () => {
			this.prepare("delete from outbox where turn_id=?").run(turnId);
		});
	}

	/** Every unregistered send, oldest first. */
	outboxList(): OutboxEntry[] {
		const rows = this.prepare(
			"select turn_id, body from outbox order by created_at, rowid",
		).all() as { turn_id: string; body: Uint8Array }[];
		return rows.map(
			(row) =>
				JSON.parse(
					this.sealer.open(row.body, `outbox|${row.turn_id}`),
				) as OutboxEntry,
		);
	}

	/** Adds a message to the chat's queue, last (a message already queued keeps its place). Durable. */
	queuePut(entry: QueuedSend) {
		this.write("queue-put", true, () => {
			if (
				this.prepare("select 1 from queue where message_id=?").get(
					entry.messageId,
				)
			)
				return;
			const next = this.prepare(
				"select coalesce(max(seq),0)+1 n from queue where chat_id=?",
			).get(entry.chatId) as { n: number };
			this.prepare(
				"insert into queue(message_id, chat_id, seq, body) values(?,?,?,?)",
			).run(
				entry.messageId,
				entry.chatId,
				Number(next.n),
				this.sealer.seal(JSON.stringify(entry), `queue|${entry.messageId}`),
			);
		});
	}

	/** A chat's waiting messages, first to send first. */
	queueList(chatId: string): QueuedSend[] {
		const rows = this.prepare(
			"select message_id, body from queue where chat_id=? order by seq",
		).all(chatId) as { message_id: string; body: Uint8Array }[];
		return rows.map(
			(row) =>
				JSON.parse(
					this.sealer.open(row.body, `queue|${row.message_id}`),
				) as QueuedSend,
		);
	}

	/** The chats that have a message waiting. */
	queueChats(): string[] {
		return (
			this.prepare("select distinct chat_id from queue").all() as {
				chat_id: string;
			}[]
		).map((row) => row.chat_id);
	}

	/** Rewrites a waiting message in its place (an edit, Send now). */
	queueUpdate(entry: QueuedSend) {
		this.write("queue-update", true, () => {
			this.prepare("update queue set body=? where message_id=?").run(
				this.sealer.seal(JSON.stringify(entry), `queue|${entry.messageId}`),
				entry.messageId,
			);
		});
	}

	queueRemove(messageId: string) {
		this.write("queue-remove", true, () => {
			this.prepare("delete from queue where message_id=?").run(messageId);
		});
	}

	/** Every chat's wakes; one that cannot be read is left out, so it never holds up the others. */
	wakes(): LocalWake[] {
		const rows = this.prepare("select id, body from local_wake").all() as {
			id: string;
			body: Uint8Array;
		}[];
		return rows.flatMap((row) => {
			try {
				return [
					JSON.parse(
						this.sealer.open(row.body, `local-wake|${row.id}`),
					) as LocalWake,
				];
			} catch {
				return [];
			}
		});
	}

	wakeSave(wake: LocalWake) {
		this.write("wake-save", true, () => {
			this.prepare(
				"insert into local_wake(id, body) values(?,?) on conflict(id) do update set body=excluded.body",
			).run(
				wake.id,
				this.sealer.seal(JSON.stringify(wake), `local-wake|${wake.id}`),
			);
		});
	}

	wakeRemove(id: string) {
		this.write("wake-remove", false, () => {
			this.prepare("delete from local_wake where id=?").run(id);
		});
	}

	/** The position of an item by its id (the last one if an id repeats), or null. */
	positionOfItem(chatId: string, itemId: string): number | null {
		const row = this.prepare(
			"select max(position) p from item where chat_id=? and item_id=?",
		).get(chatId, itemId) as { p: number | null };
		return row.p === null ? null : Number(row.p);
	}

	/** Items from `from` (inclusive) to `to` (exclusive), decrypted, in order. */
	itemsRange(
		chatId: string,
		from: number,
		to: number,
	): { position: number; rev: number; item: SessionItem }[] {
		return (
			this.prepare(
				"select position, rev, body from item where chat_id=? and position>=? and position<? order by position",
			).all(chatId, from, to) as {
				position: number;
				rev: number;
				body: Uint8Array;
			}[]
		).map((row) => ({
			position: Number(row.position),
			rev: Number(row.rev),
			item: JSON.parse(
				this.sealer.open(row.body, `item|${chatId}|${row.position}`),
			) as SessionItem,
		}));
	}

	/** The first position written after revision `rev`, or null when nothing changed since. */
	firstChangedAfter(chatId: string, rev: number): number | null {
		const row = this.prepare(
			"select min(position) p from item where chat_id=? and rev>?",
		).get(chatId, rev) as { p: number | null };
		return row.p === null ? null : Number(row.p);
	}

	/**
	 * The background commands the chat's cards leave open, and since when that
	 * holds: now, or the start of the turn that runs (its own are in its live
	 * items first). Kept by item revision, so a read opens only the cards
	 * written since the last one.
	 */
	openCommands(chatId: string): OpenCommands & {
		readonly itemIds: ReadonlyMap<string, string>;
	} {
		const chat = this.prepare(
			"select items_rev r, (select count(*) from item where chat_id=chat.id) n, (select min(started_at) from turn where chat_id=chat.id and state='running') s from chat where id=?",
		).get(chatId) as { r: number; n: number; s: number | null } | undefined;
		const at = chat?.s == null ? this.now() : Number(chat.s);
		if (!chat) return { at, running: [], itemIds: new Map() };
		let held = this.openCards.get(chatId);
		if (!held || held.rev > Number(chat.r)) {
			held = { rev: -1, cards: new Map() };
			this.openCards.set(chatId, held);
		}
		if (held.rev !== Number(chat.r)) {
			const rows = this.prepare(
				held.rev < 0
					? `select position, item_id, body from item where chat_id=? and rev>? and kind='dynamicToolCall' order by position desc limit ${OPEN_CARDS_SCANNED}`
					: "select position, item_id, case when kind='dynamicToolCall' then body end body from item where chat_id=? and rev>?",
			).all(chatId, held.rev) as {
				position: number;
				item_id: string;
				body: Uint8Array | null;
			}[];
			for (const row of rows) {
				const position = Number(row.position);
				held.cards.delete(position);
				if (!row.body) continue;
				const text = this.sealer.open(row.body, `item|${chatId}|${position}`);
				if (!text.includes('"background":{')) continue;
				const { background } = JSON.parse(text) as {
					background?: BackgroundCommandRecord;
				};
				if (background?.id && background.exitCode === undefined)
					held.cards.set(position, { background, itemId: row.item_id });
			}
			held.rev = Number(chat.r);
		}
		// Rows past the end were removed (a turn rewritten shorter).
		for (const position of held.cards.keys())
			if (position >= Number(chat.n)) held.cards.delete(position);
		const cards = [...held.cards].sort(([a], [b]) => a - b);
		return {
			at,
			running: cards.map(([, card]) => card.background),
			itemIds: new Map(
				cards.map(([, card]) => [card.background.id, card.itemId]),
			),
		};
	}

	/** One item whole, by id, when it is a tool call or a canvas (what a page read cuts). */
	itemDetail(chatId: string, itemId: string): SessionItem | null {
		const row = this.prepare(
			"select position, body from item where chat_id=? and item_id=? and kind in ('dynamicToolCall','canvas') order by position desc limit 1",
		).get(chatId, itemId) as { position: number; body: Uint8Array } | undefined;
		return row
			? (JSON.parse(
					this.sealer.open(row.body, `item|${chatId}|${row.position}`),
				) as SessionItem)
			: null;
	}

	// ---- tool journal -------------------------------------------------------------

	/**
	 * A tool call's claim. Unanswered calls of an earlier run of the app are
	 * closed as interrupted and never run again.
	 */
	claimCall(chatId: string, requestId: string, epoch: string): CommandReceipt {
		return this.write("journal", false, () => {
			const row = this.prepare(
				"select owner_epoch, status, body from tool_journal where chat_id=? and request_id=?",
			).get(chatId, requestId) as
				| { owner_epoch: string; status: string; body: Uint8Array | null }
				| undefined;
			if (!row) {
				this.prepare(
					"insert into tool_journal(chat_id, request_id, owner_epoch, status, updated_at) values(?,?,?,?,?)",
				).run(chatId, requestId, epoch, "processing", this.now());
				return { kind: "claimed" } as const;
			}
			if (row.status === "processing" && row.owner_epoch === epoch)
				return { kind: "processing" } as const;
			if (row.status === "processing") {
				const response: AgentTaskToolResponse = {
					id: requestId,
					ok: false,
					error: INTERRUPTED_ERROR,
				};
				this.closeCall(chatId, requestId, "interrupted", response);
				return { kind: "done", response } as const;
			}
			return {
				kind: "done",
				response: this.openCall(chatId, requestId, row.body),
			} as const;
		});
	}

	completeCall(chatId: string, response: AgentTaskToolResponse) {
		this.write("journal", false, () =>
			this.closeCall(chatId, response.id, "done", response),
		);
	}

	/** Whether the call is still this run's and processing. */
	callIsProcessing(chatId: string, requestId: string, epoch: string) {
		const row = this.prepare(
			"select owner_epoch, status from tool_journal where chat_id=? and request_id=?",
		).get(chatId, requestId) as
			| { owner_epoch: string; status: string }
			| undefined;
		return row?.status === "processing" && row.owner_epoch === epoch;
	}

	private closeCall(
		chatId: string,
		requestId: string,
		status: "done" | "interrupted",
		response: AgentTaskToolResponse,
	) {
		this.prepare(
			`insert into tool_journal(chat_id, request_id, owner_epoch, status, body, updated_at) values(?,?,?,?,?,?)
			 on conflict(chat_id, request_id) do update set status=excluded.status, body=excluded.body, updated_at=excluded.updated_at`,
		).run(
			chatId,
			requestId,
			"",
			status,
			this.sealer.seal(
				JSON.stringify(response),
				`journal|${chatId}|${requestId}`,
			),
			this.now(),
		);
	}

	private openCall(
		chatId: string,
		requestId: string,
		body: Uint8Array | null,
	): AgentTaskToolResponse {
		if (!body) return { id: requestId, ok: false, error: INTERRUPTED_ERROR };
		return JSON.parse(
			this.sealer.open(body, `journal|${chatId}|${requestId}`),
		) as AgentTaskToolResponse;
	}

	// ---- restart recovery -----------------------------------------------------------

	/**
	 * After a crash: a turn left running by another run of the app (a different
	 * epoch) is settled as interrupted, the way a turn the person stopped is: its
	 * unanswered tool calls are closed as interrupted, its tool items still
	 * showing "in progress" are settled as failed, the person's message stops its
	 * clock, and a quiet "stopped" notice closes the turn. The message and any
	 * partial answer stay. The chat is idle again (a message sent next starts,
	 * waiting ones run); nothing here replays the turn. Turns and chats an
	 * earlier build left as `resumable` / `interrupted` are settled the same way.
	 * `settled` names each turn for the server's side (the runner tells it).
	 * Content-free counts.
	 */
	recoverOrphans(
		epoch: string,
		/**
		 * Present: the sweep of THIS launch's own turns instead of the last
		 * launch's: a running turn older than `olderThanMs` that no run holds
		 * (`live`) ended without settling, and is settled the same way.
		 */
		sweep?: {
			readonly live: ReadonlySet<string>;
			readonly olderThanMs: number;
		},
	) {
		return this.write("recover", true, () => {
			const turns = (
				sweep
					? (this.prepare(
							"select id, chat_id, first_item_id from turn where state in ('running','resumable') and owner_epoch=? and started_at<?",
						).all(epoch, this.now() - sweep.olderThanMs) as {
							id: string;
							chat_id: string;
							first_item_id: string | null;
						}[])
					: (this.prepare(
							"select id, chat_id, first_item_id from turn where state in ('running','resumable') and owner_epoch<>?",
						).all(epoch) as {
							id: string;
							chat_id: string;
							first_item_id: string | null;
						}[])
			).filter((turn) => !sweep?.live.has(turn.id));
			let interruptedCalls = 0;
			let settledItems = 0;
			const settled: { chatId: string; turnId: string }[] = [];
			for (const turn of turns) {
				this.prepare(
					"update turn set state='interrupted', ended_at=?, run_attempts=run_attempts+1 where id=?",
				).run(this.now(), turn.id);
				this.prepare(
					"update chat set state='idle' where id=? and state in ('running','interrupted')",
				).run(turn.chat_id);
				const open = this.prepare(
					sweep
						? "select request_id from tool_journal where chat_id=? and status='processing' and ?=?"
						: "select request_id from tool_journal where chat_id=? and status='processing' and owner_epoch<>?",
				).all(turn.chat_id, ...(sweep ? [1, 1] : [epoch])) as {
					request_id: string;
				}[];
				for (const call of open) {
					this.closeCall(turn.chat_id, call.request_id, "interrupted", {
						id: call.request_id,
						ok: false,
						error: INTERRUPTED_ERROR,
					});
					interruptedCalls++;
				}
				const from = turn.first_item_id
					? ((
							this.prepare(
								"select max(position) p from item where chat_id=? and item_id=?",
							).get(turn.chat_id, turn.first_item_id) as { p: number | null }
						).p ?? 0)
					: 0;
				const tail = this.prepare(
					"select position, body from item where chat_id=? and position>=? order by position",
				).all(turn.chat_id, from) as { position: number; body: Uint8Array }[];
				const items = tail.map(
					(row) =>
						JSON.parse(
							this.sealer.open(
								row.body,
								`item|${turn.chat_id}|${row.position}`,
							),
						) as Record<string, unknown>,
				);
				const noticeId = `${turn.id}:interrupted`;
				const now = this.now();
				let userAt = -1;
				items.forEach((item, index) => {
					if (item.status === "inProgress") {
						items[index] = { ...item, status: "failed" };
						settledItems++;
					}
					if (item.kind === "userMessage" && !item.queued) userAt = index;
				});
				// The person's message stops its clock (the "Worked for" line).
				const timing = (items[userAt] as { timing?: Record<string, number> })
					?.timing;
				if (userAt >= 0 && timing && timing.completedAt === undefined)
					items[userAt] = {
						...items[userAt],
						timing: {
							...timing,
							completedAt: Math.max(timing.startedAt ?? now, now),
						},
					};
				if (!items.some((item) => item.id === noticeId))
					items.push({
						kind: "notice",
						id: noticeId,
						message: INTERRUPTED_NOTICE,
						stopped: true,
					});
				this.apply(turn.chat_id, turn.id, {
					fromId: String(items[0]?.id ?? turn.first_item_id ?? ""),
					items: items as unknown as SessionItem[],
				});
				settled.push({ chatId: turn.chat_id, turnId: turn.id });
				this.itemHashes.delete(turn.chat_id);
				this.refs.delete(turn.chat_id);
			}
			// A chat an earlier build marked interrupted whose turn is gone or settled.
			this.prepare(
				"update chat set state='idle' where state='interrupted'",
			).run();
			return { turns: turns.length, interruptedCalls, settledItems, settled };
		});
	}

	// ---- the sealed inbox (messages from the person's other devices) ----------------

	/** Durable before it returns (the server's copy is deleted after this). Once per message id. */
	storeInboxMessage(input: {
		readonly chatId: string;
		readonly messageId: string;
		readonly plaintext: Uint8Array;
	}): "stored" | "duplicate" {
		return this.write("inbox", true, () => {
			const result = this.prepare(
				"insert or ignore into inbox(message_id, chat_id, received_at, body) values(?,?,?,?)",
			).run(
				input.messageId,
				input.chatId,
				this.now(),
				this.sealer.seal(
					Buffer.from(input.plaintext).toString("base64"),
					`inbox|${input.chatId}|${input.messageId}`,
				),
			);
			return Number(result.changes) > 0 ? "stored" : "duplicate";
		});
	}

	inboxMessages(): {
		chatId: string;
		messageId: string;
		receivedAt: number;
		plaintext: Uint8Array;
	}[] {
		const rows = this.prepare(
			"select message_id, chat_id, received_at, body from inbox order by rowid",
		).all() as {
			message_id: string;
			chat_id: string;
			received_at: number;
			body: Uint8Array;
		}[];
		return rows.map((row) => ({
			chatId: row.chat_id,
			messageId: row.message_id,
			receivedAt: Number(row.received_at),
			plaintext: Buffer.from(
				this.sealer.open(row.body, `inbox|${row.chat_id}|${row.message_id}`),
				"base64",
			),
		}));
	}

	removeInboxMessage(messageId: string) {
		this.write("inbox-remove", false, () => {
			this.prepare("delete from inbox where message_id=?").run(messageId);
		});
	}

	// ---- canvases and blobs (the store is ready for them; phase 1 does not write them) ----

	putCanvas(chatId: string, canvasId: string, rev: number, canvas: unknown) {
		this.write("canvas", false, () => {
			this.touchChat(chatId);
			this.prepare(
				"insert or replace into canvas(chat_id, canvas_id, rev, hash, body) values(?,?,?,?,?)",
			).run(
				chatId,
				canvasId,
				rev,
				this.sealer.hash(canvas),
				this.sealer.seal(
					JSON.stringify(canvas),
					`canvas|${chatId}|${canvasId}`,
				),
			);
		});
	}

	canvas(chatId: string, canvasId: string): unknown | null {
		const row = this.prepare(
			"select body from canvas where chat_id=? and canvas_id=?",
		).get(chatId, canvasId) as { body: Uint8Array } | undefined;
		return row
			? JSON.parse(this.sealer.open(row.body, `canvas|${chatId}|${canvasId}`))
			: null;
	}

	/** A file's bytes, sealed, on disk under `blobs/<aa>/<keyed hash>`; returns the hash. */
	putBlob(bytes: Uint8Array, mime?: string): string {
		const hash = hex(this.sealer.digest(bytes));
		const file = path.join(this.directory, "blobs", hash.slice(0, 2), hash);
		if (!fs.existsSync(file)) {
			fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
			const temporary = `${file}.${process.pid}.tmp`;
			const descriptor = fs.openSync(temporary, "w", 0o600);
			try {
				fs.writeSync(
					descriptor,
					this.sealer.seal(
						Buffer.from(bytes).toString("base64"),
						`blob|${hash}`,
					),
				);
				fs.fsyncSync(descriptor);
			} finally {
				fs.closeSync(descriptor);
			}
			fs.renameSync(temporary, file);
		}
		this.prepare(
			"insert or ignore into blob(hash, bytes, mime, created_at) values(?,?,?,?)",
		).run(hash, bytes.byteLength, mime ?? null, this.now());
		return hash;
	}

	blob(hash: string): Buffer | null {
		if (!/^[0-9a-f]{64}$/.test(hash)) return null;
		try {
			const record = fs.readFileSync(
				path.join(this.directory, "blobs", hash.slice(0, 2), hash),
			);
			return Buffer.from(this.sealer.open(record, `blob|${hash}`), "base64");
		} catch {
			return null;
		}
	}

	// ---- parity and health --------------------------------------------------------------

	recordParity(input: {
		chatId: string;
		ok: boolean;
		serverItems: number;
		localItems: number;
		mismatches: number;
	}) {
		this.write("parity", false, () => {
			this.prepare(
				"insert into parity(chat_id, checked_at, ok, server_items, local_items, mismatches) values(?,?,?,?,?,?)",
			).run(
				input.chatId,
				this.now(),
				input.ok ? 1 : 0,
				input.serverItems,
				input.localItems,
				input.mismatches,
			);
			// Only the latest result per chat is kept.
			this.prepare(
				"delete from parity where chat_id=? and checked_at<(select max(checked_at) from parity where chat_id=?)",
			).run(input.chatId, input.chatId);
		});
	}

	parityResults() {
		return (
			this.prepare(
				"select chat_id, ok, server_items, local_items, mismatches, checked_at from parity",
			).all() as {
				chat_id: string;
				ok: number;
				server_items: number;
				local_items: number;
				mismatches: number;
				checked_at: number;
			}[]
		).map((row) => ({
			chatId: row.chat_id,
			ok: row.ok === 1,
			serverItems: Number(row.server_items),
			localItems: Number(row.local_items),
			mismatches: Number(row.mismatches),
			checkedAt: Number(row.checked_at),
		}));
	}

	/** SQLite's full integrity check ("ok" when sound). */
	integrity() {
		return (
			this.db.prepare("pragma integrity_check").all() as {
				integrity_check: string;
			}[]
		)
			.map((row) => sqlText(row.integrity_check))
			.join(",");
	}

	/** Every sealed record opens under its place (no tag fails): the count of records that did not. */
	undecryptable() {
		let failed = 0;
		for (const { id } of this.chats()) {
			try {
				this.items(id);
				this.messages(id);
			} catch {
				failed++;
			}
		}
		return failed;
	}

	close() {
		this.statements.clear();
		this.db.close();
	}
}
