/**
 * A computer with a few hundred chats, as some people have: written straight
 * into the app's own store while the app is closed (the store's own calls, as
 * a turn writes them), so a journey starts with them without running hundreds
 * of turns.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PLAIN_KEY } from "../src/local/store-chats/crypto";
import { ChatStore } from "../src/local/store-chats/store";

const OUTPUT = `${"src/server/config.ts:12  const raw = readFileSync(path, 'utf8')\n".repeat(30)}`;

function turnItems(chat: number, turn: number, folder: string) {
	const tag = `c${chat}t${turn}`;
	return [
		{
			kind: "userMessage",
			id: `${tag}-u`,
			text: `Turn ${turn} of chat ${chat}: read the config once`,
		},
		{
			kind: "commandExecution",
			id: `${tag}-cmd`,
			command: `rg -n readFileSync src # ${turn}`,
			cwd: folder,
			status: "completed",
			output: OUTPUT,
			exitCode: 0,
		},
		{
			kind: "agentMessage",
			id: `${tag}-a`,
			text: `MANY ${chat}/${turn}: the config is now read once.`,
			phase: "final_answer",
		},
	];
}

/** Adds `count` finished chats (the last `long` of them with 300 turns) to a project of the app's store; their ids, newest last. */
export function seedChats(input: {
	profile: string;
	projectFolder: string;
	count: number;
	long?: number;
}) {
	const root = join(input.profile, "chats");
	const account = readdirSync(root).find((name) =>
		existsSync(join(root, name, "plain-store.txt")),
	);
	if (!account) throw new Error(`No plain chat store under ${root}`);
	const store = ChatStore.open(join(root, account), PLAIN_KEY);
	const ids: string[] = [];
	try {
		const projectId = store.addLocalProject(input.projectFolder).id;
		for (let n = 0; n < input.count; n++) {
			const turns = n >= input.count - (input.long ?? 0) ? 300 : 2 + (n % 9);
			const chatId = crypto.randomUUID();
			const items = Array.from({ length: turns }, (_, t) =>
				turnItems(n, t, input.projectFolder),
			).flat();
			const first = items[0] as { id: string; text: string };
			store.receiveTurn({
				chatId,
				turnId: `seed-${n}`,
				epoch: "seed",
				fromId: first.id,
				items: [first] as never,
				messages: [{ role: "user", content: first.text }],
				messagesFrom: 0,
			});
			store.finalizeTurn({
				chatId,
				turnId: `seed-${n}`,
				state: "completed",
				fromId: first.id,
				items: items as never,
			});
			store.setChatMeta(chatId, {
				folder: input.projectFolder,
				projectId,
				localOnly: true,
			} as never);
			ids.push(chatId);
		}
	} finally {
		store.close();
	}
	return ids;
}
