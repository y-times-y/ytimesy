// Developer command: does the desktop app's local chat store agree with the
// server's copy of a chat? (docs/design/local-first-chats.md, phase 1.)
//
//   node --env-file=.env --import tsx scripts/local-store-check.ts \
//     --dir <userData>/chats/<account> --recovery-file <file with the recovery key> \
//     [--chat <id>]            (default: every chat in the store)
//
// Reads the server's copy from agent_session_item through DATABASE_URL
// (development or a local rehearsal database only: the production database is
// refused). Opens a COPY of the store, never the live one, so it cannot
// disturb a running app. Prints counts and OK or mismatch per chat, never
// content. Exit code 1 when any chat disagrees.
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import pg from "pg";
import {
	open,
	parseRecoveryKey,
} from "../packages/desktop/src/local/store-chats/crypto";
import {
	checkChat,
	describeStoreCheck,
	type ServerItem,
	storeCheck,
} from "../packages/desktop/src/local/store-chats/parity";
import { ChatStore } from "../packages/desktop/src/local/store-chats/store";

const { values } = parseArgs({
	options: {
		dir: { type: "string" },
		"recovery-file": { type: "string" },
		chat: { type: "string" },
	},
});
if (!values.dir || !values["recovery-file"])
	throw new Error("--dir <account directory> and --recovery-file are required");
const url = process.env.DATABASE_URL ?? "";
if (!url) throw new Error("DATABASE_URL is required (a development database).");
// Fails closed: the production project ref is not kept in this public repo.
const productionRef = process.env.YTIMESY_PRODUCTION_DATABASE_REF ?? "";
if (!productionRef)
	throw new Error(
		"Set YTIMESY_PRODUCTION_DATABASE_REF so this can refuse the production database.",
	);
if (url.includes(productionRef))
	throw new Error("This runs on a development or rehearsal database only.");

// The data key from the recovery key (keys.json holds it wrapped under that key).
const source = resolve(values.dir);
const copy = mkdtempSync(join(tmpdir(), "local-store-check-"));
cpSync(source, copy, { recursive: true });
const recoveryText = readFileSync(values["recovery-file"], "utf8");
const found =
	/YTY1(?:-[A-Za-z2-7]{1,4})+/.exec(recoveryText)?.[0] ?? recoveryText;
const keys = JSON.parse(readFileSync(join(copy, "keys.json"), "utf8")) as {
	recoveryWrap: string;
};
const dataKey = open(
	parseRecoveryKey(found),
	Buffer.from(keys.recoveryWrap, "base64"),
	"recovery-wrap",
);

const store = ChatStore.open(copy, dataKey, { passive: true });
const client = new pg.Client({ connectionString: url });
await client.connect();
let failed = 0;
try {
	const chats = values.chat
		? [values.chat]
		: store.chats().map((chat) => chat.id);
	for (const chatId of chats) {
		const { rows } = await client.query<{ item: unknown; rev: string }>(
			"select item, rev from agent_session_item where session_id=$1 order by position",
			[chatId],
		);
		const server: ServerItem[] = rows.map((row) => ({
			item: row.item,
			rev: Number(row.rev),
		}));
		// A chat still running has a server copy ahead of the last write.
		const running =
			store.chats().find((chat) => chat.id === chatId)?.state === "running";
		// checkChat also records the result in this COPY, so the summary line below
		// ("Compared with the server") counts what this command just compared (it
		// reads the recorded results, which only the app's own verify mode wrote).
		const report = await checkChat(
			store,
			chatId,
			{ items: async () => server },
			{ allowServerAhead: running },
		);
		if (!report.ok) failed++;
		console.log(
			`${report.ok ? "OK      " : "MISMATCH"} chat=${chatId} server=${report.serverItems} local=${report.localItems} alignedAt=${report.alignedAt} missingLocal=${report.missingLocal} extraLocal=${report.extraLocal} ids=${report.idMismatches} content=${report.contentMismatches} revOrder=${report.revOrderViolations} incomplete=${report.incomplete}`,
		);
	}
	console.log(describeStoreCheck(storeCheck(store)));
} finally {
	store.close();
	await client.end();
	rmSync(copy, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
