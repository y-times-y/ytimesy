// Throwaway prototype of the local chat store (docs/design/local-first-spike.md).
// node:sqlite + optional field-level AES-256-GCM. CommonJS so it loads in the
// Electron main process, a worker_thread and a utilityProcess unchanged.
"use strict";
const { DatabaseSync } = require("node:sqlite");
const crypto = require("node:crypto");

const SCHEMA = `
create table if not exists meta (k text primary key, v blob);
create table if not exists chat (id text primary key, state text not null default 'idle', items_rev integer not null default 0);
create table if not exists item (
  chat_id text not null, position integer not null, kind text, starts_turn integer not null default 0,
  rev integer not null, body blob not null, primary key (chat_id, position)) without rowid;
create table if not exists turn (
  id text primary key, chat_id text not null, state text not null, owner_epoch text, run_attempts integer not null default 0,
  started_at integer, ended_at integer);
create table if not exists message (chat_id text not null, position integer not null, turn_id text not null, body blob not null, primary key (chat_id, position)) without rowid;
create table if not exists tool_journal (turn_id text not null, call_id text not null, status text not null, result blob, primary key (turn_id, call_id));
create table if not exists tok (h blob not null, chat_id text not null, position integer not null);
create index if not exists tok_h on tok(h);
`;

// ---- field encryption -------------------------------------------------------
// record = 0x01 | nonce(12) | ciphertext | tag(16); AAD binds the row identity so
// a ciphertext cannot be moved to another chat or position.
function seal(key, plaintext, aad) {
	const nonce = crypto.randomBytes(12);
	const c = crypto.createCipheriv("aes-256-gcm", key, nonce);
	c.setAAD(Buffer.from(aad));
	const ct = Buffer.concat([c.update(plaintext), c.final()]);
	return Buffer.concat([Buffer.from([1]), nonce, ct, c.getAuthTag()]);
}
function open(key, record, aad) {
	if (record[0] !== 1) throw new Error("unknown record version");
	const d = crypto.createDecipheriv("aes-256-gcm", key, record.subarray(1, 13));
	d.setAAD(Buffer.from(aad));
	d.setAuthTag(record.subarray(record.length - 16));
	return Buffer.concat([d.update(record.subarray(13, record.length - 16)), d.final()]);
}

function deriveIndexKey(dataKey) {
	return Buffer.from(crypto.hkdfSync("sha256", dataKey, Buffer.alloc(0), "ytimesy-index-v1", 32));
}

const tokenize = (text) => [...new Set(text.toLowerCase().match(/[a-z0-9_]{3,40}/g) ?? [])];

class Store {
	/** @param {{key?: Buffer|null, sync?: string, fullfsync?: boolean, locking?: string, blindIndex?: boolean, journal?: string}} o */
	constructor(path, o = {}) {
		this.key = o.key ?? null; // null = plaintext
		this.indexKey = this.key && o.blindIndex ? deriveIndexKey(this.key) : null;
		this.db = new DatabaseSync(path);
		const sql = (s) => this.db.exec(s);
		sql("pragma busy_timeout=5000");
		if (o.locking) sql(`pragma locking_mode=${o.locking}`);
		sql(`pragma journal_mode=${o.journal ?? "WAL"}`);
		sql(`pragma synchronous=${o.sync ?? "NORMAL"}`);
		if (o.fullfsync) sql("pragma fullfsync=1; pragma checkpoint_fullfsync=1");
		sql("pragma wal_autocheckpoint=1000");
		sql(SCHEMA);
		this.q = {
			insItem: this.db.prepare("insert or replace into item(chat_id,position,kind,starts_turn,rev,body) values(?,?,?,?,?,?)"),
			insTok: this.db.prepare("insert into tok(h,chat_id,position) values(?,?,?)"),
			page: this.db.prepare("select position,kind,rev,body from item where chat_id=? and position<? order by position desc limit ?"),
			all: this.db.prepare("select position,body from item where chat_id=? order by position"),
			nextPos: this.db.prepare("select coalesce(max(position)+1,0) n from item where chat_id=?"),
		};
	}
	encode(chat, pos, text) {
		return this.key ? seal(this.key, Buffer.from(text), `${chat}:${pos}`) : Buffer.from(text);
	}
	decode(chat, pos, blob) {
		return (this.key ? open(this.key, Buffer.from(blob), `${chat}:${pos}`) : Buffer.from(blob)).toString("utf8");
	}
	begin() { this.db.exec("begin immediate"); }
	commit() { this.db.exec("commit"); }
	rollback() { this.db.exec("rollback"); }
	appendItem(chat, item, { startsTurn = 0, searchable = true } = {}) {
		const pos = this.q.nextPos.get(chat).n;
		const text = typeof item === "string" ? item : JSON.stringify(item);
		this.q.insItem.run(chat, pos, item.kind ?? null, startsTurn, pos + 1, this.encode(chat, pos, text));
		if (this.indexKey && searchable) {
			for (const t of tokenize(text).slice(0, 400))
				this.q.insTok.run(crypto.createHmac("sha256", this.indexKey).update(t).digest().subarray(0, 8), chat, pos);
		}
		return pos;
	}
	page(chat, { before = 2 ** 53, limit = 100, parse = false } = {}) {
		return this.q.page.all(chat, before, limit).reverse().map((r) => {
			const text = this.decode(chat, r.position, r.body);
			return { position: r.position, rev: r.rev, item: parse ? JSON.parse(text) : text };
		});
	}
	allDecrypted(chat) {
		return this.q.all.all(chat).map((r) => ({ position: r.position, text: this.decode(chat, r.position, r.body) }));
	}
	searchBlind(word) {
		const h = crypto.createHmac("sha256", this.indexKey).update(word.toLowerCase()).digest().subarray(0, 8);
		return this.db.prepare("select chat_id,position from tok where h=?").all(h);
	}
	integrity() { return this.db.prepare("pragma integrity_check").all().map((r) => r.integrity_check).join(","); }
	close() { this.db.close(); }
}

module.exports = { Store, seal, open, deriveIndexKey, tokenize };
