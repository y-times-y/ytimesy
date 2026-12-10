/**
 * Full-text search over the chats this computer holds, for the sidebar's
 * search field. An SQLite FTS5 table in MEMORY, built from the user's and the
 * agent's messages in small steps and rebuilt on each launch.
 *
 * Why memory and not the store's file: the store seals the content of every
 * item field by field (crypto.ts), and an FTS5 table keeps its words in the
 * clear. A table in the store's file would put every chat's words on disk
 * unsealed. In memory the words exist only while the app runs; the cost is a
 * rebuild at each launch (a few chats per step, off the runner's turns).
 *
 * Only messages are indexed: no tool output, reasoning, file contents or
 * attachments. Nothing here leaves this computer: the page asks over IPC and
 * gets back at most `limit` hits, each a chat id, an item position and a
 * short snippet.
 */
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import type { ChatStore } from "./store.ts";

/** What the index reads: the chats' revisions (cheap) and one chat's decrypted items. */
export type SearchSource = {
	chatRevs(): { id: string; itemsRev: number }[];
	items(chatId: string): { position: number; item: SessionItem }[];
};

/** The store as the index reads it: revisions without decrypting, items decrypted one chat at a time. */
export function searchSourceOf(store: ChatStore): SearchSource {
	return {
		chatRevs: () =>
			store.chats().map((chat) => ({ id: chat.id, itemsRev: chat.itemsRev })),
		items: (chatId) => store.items(chatId),
	};
}

export type SearchHit = {
	readonly chatId: string;
	/** The matching item's place in the chat. */
	readonly position: number;
	readonly snippet: string;
};

export type SearchAnswer = {
	readonly hits: readonly SearchHit[];
	/** Chats not yet in the index: the hits are from the rest. */
	readonly indexing: boolean;
	readonly indexed: number;
	readonly total: number;
};

const MAX_TERMS = 8;
const TERM_MAX = 40;
/** Text kept from one item, and from one chat. */
const ITEM_CHARS = 20_000;
const CHAT_CHARS = 300_000;
const SNIPPET_CHARS = 200;
const DEFAULT_LIMIT = 40;
const MAX_LIMIT = 100;

/** An FTS5 expression of prefix terms ("login"* "page"*): every word must be there; no query syntax passes through. */
export function ftsMatchExpression(query: string): string | null {
	const terms = (query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
		.slice(0, MAX_TERMS)
		.map((term) => `"${term.slice(0, TERM_MAX)}"*`);
	return terms.length ? terms.join(" ") : null;
}

function messageText(item: SessionItem): string | null {
	if (item.kind !== "userMessage" && item.kind !== "agentMessage") return null;
	const text = typeof item.text === "string" ? item.text : "";
	return text.trim() ? text.slice(0, ITEM_CHARS) : null;
}

export class ChatSearchIndex {
	/** The words stay in memory (see the file's comment). */
	readonly inMemory = true;
	private readonly db: DatabaseSync;
	private readonly done = new Map<string, number>();
	private total = 0;
	private readonly statements = new Map<string, StatementSync>();

	constructor(private readonly source: SearchSource) {
		this.db = new DatabaseSync(":memory:");
		this.db.exec(
			`create virtual table doc using fts5(
				chat_id unindexed, position unindexed, text,
				tokenize = 'unicode61 remove_diacritics 2'
			)`,
		);
	}

	private prepare(sql: string) {
		let statement = this.statements.get(sql);
		if (!statement) {
			statement = this.db.prepare(sql);
			this.statements.set(sql, statement);
		}
		return statement;
	}

	/** Drops chats that left the store; returns the ones to (re)index, newest revision gap first as listed. */
	private pending(): string[] {
		let revs: { id: string; itemsRev: number }[];
		try {
			revs = this.source.chatRevs();
		} catch {
			return [];
		}
		this.total = revs.length;
		const live = new Set(revs.map((chat) => chat.id));
		for (const id of [...this.done.keys()]) {
			if (live.has(id)) continue;
			this.prepare("delete from doc where chat_id = ?").run(id);
			this.done.delete(id);
		}
		return revs
			.filter((chat) => this.done.get(chat.id) !== chat.itemsRev)
			.map((chat) => chat.id);
	}

	private indexChat(chatId: string, rev: number) {
		const items = this.source.items(chatId);
		this.db.exec("begin");
		try {
			this.prepare("delete from doc where chat_id = ?").run(chatId);
			const insert = this.prepare(
				"insert into doc (chat_id, position, text) values (?, ?, ?)",
			);
			let kept = 0;
			for (const { position, item } of items) {
				const text = messageText(item);
				if (!text || kept >= CHAT_CHARS) continue;
				kept += text.length;
				insert.run(chatId, position, text);
			}
			this.db.exec("commit");
		} catch (error) {
			this.db.exec("rollback");
			throw error;
		}
		this.done.set(chatId, rev);
	}

	/**
	 * Indexes up to `maxChats` chats that are new or changed. True while more
	 * remain. A chat whose items cannot be read is skipped at its revision (it
	 * is tried again when it changes), so one bad record never stalls the rest.
	 */
	step(maxChats = 3): boolean {
		const pending = this.pending();
		if (!pending.length) return false;
		let revs: Map<string, number>;
		try {
			revs = new Map(
				this.source.chatRevs().map((chat) => [chat.id, chat.itemsRev]),
			);
		} catch {
			return false;
		}
		for (const id of pending.slice(0, maxChats)) {
			const rev = revs.get(id) ?? 0;
			try {
				this.indexChat(id, rev);
			} catch {
				this.done.set(id, rev);
			}
		}
		return pending.length > maxChats;
	}

	search(query: string, limit = DEFAULT_LIMIT): SearchAnswer {
		const pending = this.pending().length;
		const base = {
			indexing: pending > 0,
			indexed: this.total - pending,
			total: this.total,
		};
		const expression = ftsMatchExpression(query);
		if (!expression) return { ...base, hits: [] };
		const cap = Math.max(1, Math.min(MAX_LIMIT, Math.floor(limit)));
		try {
			const rows = this.prepare(
				`select chat_id, position,
					snippet(doc, 2, '', '', '…', 16) as snippet,
					bm25(doc) as rank
				 from doc where doc match ? order by rank limit ?`,
			).all(expression, cap * 6) as {
				chat_id: string;
				position: number;
				snippet: string;
			}[];
			const seen = new Set<string>();
			const hits: SearchHit[] = [];
			for (const row of rows) {
				if (seen.has(row.chat_id)) continue;
				seen.add(row.chat_id);
				hits.push({
					chatId: row.chat_id,
					position: Number(row.position),
					snippet: row.snippet
						.replace(/\s+/g, " ")
						.trim()
						.slice(0, SNIPPET_CHARS),
				});
				if (hits.length >= cap) break;
			}
			return { ...base, hits };
		} catch {
			return { ...base, hits: [] };
		}
	}

	close() {
		this.statements.clear();
		this.db.close();
	}
}
