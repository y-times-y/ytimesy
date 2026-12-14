/**
 * Read-only audit of a desktop app's local chat store: for each chat, the
 * place its sidebar row says (the store's list rules, chat-reads.ts) against
 * the place its meta says its last turn ran (the model route). Prints counts
 * only, never an id, title, folder or text.
 *
 *   node --import tsx scripts/desktop-store-placement-audit.ts <store directory> <data key hex>
 *
 * The directory holds chats.db (the app's profile: chats/<account>). The key
 * is the store's 32-byte data key in hex (a plain store's is 64 zeros). The
 * database is opened read-only and immutable (no lock, no WAL or shm file
 * written), never through ChatStore.open, which migrates and writes. Run it on
 * a copy of a store, never on a store an app has open.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { Sealer } from "../packages/desktop/src/local/store-chats/crypto.ts";
import type { ChatMeta } from "../packages/desktop/src/local/store-chats/store.ts";
import { parseLocalRouteId } from "../src/domain/local-route.ts";

/** Where the sidebar row puts a chat (the store's list rules). */
export type RowPlace =
	| "computer"
	| "computer-imported"
	| "cloud-moved"
	| "server-decides";
/** Where the meta says the chat's last turn ran. */
export type MetaPlace = "computer" | "cloud" | "no-route";

export type PlacementAudit = {
	readonly chats: number;
	readonly unreadable: number;
	readonly superAgents: number;
	/** `row/meta` pairs and how many chats have each. */
	readonly pairs: Readonly<Record<string, number>>;
	/** Rows that say the computer while the last turn ran in the cloud, and the other way round. */
	readonly disagree: number;
	readonly withoutProjectId: number;
	readonly placedProjectNotLocalOnly: number;
};

export function rowPlace(meta: ChatMeta | null): RowPlace {
	if (meta?.movedToCloud) return "cloud-moved";
	if (meta?.localOnly) return "computer";
	if (meta?.importedFrom) return "computer-imported";
	return "server-decides";
}

export function metaPlace(meta: ChatMeta | null): MetaPlace {
	const route = meta?.route?.modelId;
	if (!route) return "no-route";
	return parseLocalRouteId(route) ? "computer" : "cloud";
}

function disagrees(row: RowPlace, ran: MetaPlace) {
	if (ran === "no-route" || row === "server-decides") return false;
	// A moved chat's last turn here was the computer's: the move came after it.
	if (row === "cloud-moved") return false;
	return ran === "cloud";
}

/** Reads the store at `directory` without writing anything; counts only. */
export function auditPlacement(
	directory: string,
	keyHex: string,
): PlacementAudit {
	if (!/^[0-9a-f]{64}$/i.test(keyHex))
		throw new Error("The data key must be 64 hex digits.");
	const file = join(directory, "chats.db");
	if (!existsSync(file)) throw new Error(`No chats.db in ${directory}`);
	const url = pathToFileURL(file);
	url.searchParams.set("mode", "ro");
	url.searchParams.set("immutable", "1");
	const db = new DatabaseSync(url, { readOnly: true });
	try {
		const sealer = new Sealer(Buffer.from(keyHex, "hex"));
		const rows = db.prepare("select id, meta from chat").all() as {
			id: string;
			meta: Uint8Array | null;
		}[];
		const hasProjects = Boolean(
			db
				.prepare(
					"select 1 from sqlite_master where type='table' and name='local_project'",
				)
				.get(),
		);
		const superAgents = hasProjects
			? Number(
					(
						db
							.prepare("select count(*) as n from local_project where y2=1")
							.get() as { n: number }
					).n,
				)
			: 0;
		const pairs: Record<string, number> = {};
		let unreadable = 0;
		let disagree = 0;
		let withoutProjectId = 0;
		let placedProjectNotLocalOnly = 0;
		for (const row of rows) {
			let meta: ChatMeta | null = null;
			if (row.meta) {
				try {
					meta = JSON.parse(
						sealer.open(row.meta, `chat-meta|${row.id}`),
					) as ChatMeta;
				} catch {
					unreadable++;
					continue;
				}
			}
			const shown = rowPlace(meta);
			const ran = metaPlace(meta);
			const pair = `${shown}/${ran}`;
			pairs[pair] = (pairs[pair] ?? 0) + 1;
			if (disagrees(shown, ran)) disagree++;
			if (!meta?.projectId) withoutProjectId++;
			if (meta?.placedProject && !meta.localOnly) placedProjectNotLocalOnly++;
		}
		return {
			chats: rows.length,
			unreadable,
			superAgents,
			pairs,
			disagree,
			withoutProjectId,
			placedProjectNotLocalOnly,
		};
	} finally {
		db.close();
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const [directory, keyHex] = process.argv.slice(2);
	if (!directory || !keyHex) {
		console.error(
			"usage: desktop-store-placement-audit.ts <store directory> <data key hex>",
		);
		process.exit(2);
	}
	const audit = auditPlacement(directory, keyHex);
	console.log(`chats: ${audit.chats}`);
	console.log(`unreadable meta: ${audit.unreadable}`);
	console.log(`projects with a Super agent: ${audit.superAgents}`);
	console.log("row place / last turn ran:");
	for (const [pair, count] of Object.entries(audit.pairs).sort())
		console.log(`  ${pair}: ${count}`);
	console.log(
		`row says computer, last turn ran in the cloud: ${audit.disagree}`,
	);
	console.log(`no projectId in meta: ${audit.withoutProjectId}`);
	console.log(
		`placedProject without localOnly: ${audit.placedProjectNotLocalOnly}`,
	);
}
