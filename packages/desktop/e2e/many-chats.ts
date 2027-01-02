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

/** The app's own (plain) chat store in a closed profile. */
function openStore(profile: string) {
	const root = join(profile, "chats");
	const account = readdirSync(root).find((name) =>
		existsSync(join(root, name, "plain-store.txt")),
	);
	if (!account) throw new Error(`No plain chat store under ${root}`);
	return ChatStore.open(join(root, account), PLAIN_KEY);
}

/** One finished turn: a person's message and the reply. */
function exchange(tag: string, text: string) {
	return [
		{ kind: "userMessage", id: `${tag}-u`, text },
		{
			kind: "agentMessage",
			id: `${tag}-a`,
			text: `Done: ${text}`,
			phase: "final_answer",
		},
	];
}

/** A chat with one finished turn written as a turn writes it (no meta yet). */
function finishedChat(store: ChatStore, text: string) {
	const chatId = crypto.randomUUID();
	const items = exchange(chatId.slice(0, 8), text);
	const first = items[0] as { id: string; text: string };
	store.receiveTurn({
		chatId,
		turnId: `seed-${chatId}`,
		epoch: "seed",
		fromId: first.id,
		items: [first] as never,
		messages: [{ role: "user", content: first.text }],
		messagesFrom: 0,
	});
	store.finalizeTurn({
		chatId,
		turnId: `seed-${chatId}`,
		state: "completed",
		fromId: first.id,
		items: items as never,
	});
	return chatId;
}

/**
 * A store as an app that has been used for a while holds it: sessions
 * imported from Claude Code and Codex (one whole, one still a stub), older
 * chats whose meta has no projectId, route or placedProject (one with no meta
 * at all), a chat moved from the cloud to this computer and back, projects
 * made with and without a Super agent, and one made from a chat's folder.
 * Folders are the journey's repositories. Returns each chat's id by kind.
 */
export function seedMessyStore(input: {
	profile: string;
	folders: { shop: string; docs: string; api: string };
	/** A model route of this computer (local/...) for chats that ran here. */
	localRoute: string;
}) {
	const store = openStore(input.profile);
	try {
		const { shop, docs, api } = input.folders;
		const shopProject = store.addLocalProject(shop);
		store.addLocalProject(docs, { y2: false });
		// Imported whole from Claude Code.
		const claude = crypto.randomUUID();
		store.importHistory({
			chatId: claude,
			turnId: `import-${claude}`,
			items: exchange("claude", "Imported: fix the cart total") as never,
			messages: [{ role: "user", content: "Imported: fix the cart total" }],
			title: "Imported: fix the cart total",
			source: "Claude Code",
			folder: shop,
		});
		// Listed from Codex, its history not read yet.
		const codex = crypto.randomUUID();
		store.importStubs([
			{
				chatId: codex,
				sessionKey: `codex-${codex}`,
				title: "Imported: tidy the API errors",
				source: "Codex",
				folder: api,
				originalUpdatedAt: Date.now() - 86_400_000,
			},
		]);
		// Older chats: meta with a folder only, and no meta at all.
		const folderOnly = finishedChat(store, "Older: write the docs index");
		store.setChatMeta(folderOnly, { folder: docs, localOnly: true });
		const noMeta = finishedChat(store, "Older: no meta at all");
		// Moved from the cloud to this computer, then back to the cloud.
		const moved = crypto.randomUUID();
		store.adoptCloudChat({
			chatId: moved,
			title: "Moved: checkout copy",
			folder: shop,
			branch: null,
			items: exchange("moved", "Moved: checkout copy") as never,
		});
		store.setChatMeta(moved, { movedToCloud: true, projectId: shopProject.id });
		// A chat that ran here in a folder with no project, then the folder's project.
		const ranHere = finishedChat(store, "Ran here: add the health route");
		store.setChatMeta(ranHere, {
			folder: api,
			localOnly: true,
			route: { modelId: input.localRoute, revision: "seed" },
			turnCount: 1,
		});
		store.addLocalProject(api, { y2: false });
		return { claude, codex, folderOnly, noMeta, moved, ranHere };
	} finally {
		store.close();
	}
}

/** Adds `count` finished chats (the last `long` of them with 300 turns) to a project of the app's store; their ids, newest last. */
export function seedChats(input: {
	profile: string;
	projectFolder: string;
	count: number;
	long?: number;
}) {
	const store = openStore(input.profile);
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

/** A finished chat of a project whose reply is one canvas; its id. */
export function seedCanvasChat(input: {
	profile: string;
	projectFolder: string;
	title: string;
	html: string;
}) {
	const store = openStore(input.profile);
	try {
		const projectId = store.addLocalProject(input.projectFolder).id;
		const chatId = crypto.randomUUID();
		const ask = {
			kind: "userMessage",
			id: "canvas-u",
			text: "Show the design",
		};
		store.receiveTurn({
			chatId,
			turnId: `seed-${chatId}`,
			epoch: "seed",
			fromId: ask.id,
			items: [ask] as never,
			messages: [{ role: "user", content: ask.text }],
			messagesFrom: 0,
		});
		store.finalizeTurn({
			chatId,
			turnId: `seed-${chatId}`,
			state: "completed",
			fromId: ask.id,
			items: [
				ask,
				{
					kind: "canvas",
					id: "canvas-1",
					title: input.title,
					revision: 1,
					html: input.html,
				},
			] as never,
		});
		store.setChatMeta(chatId, {
			folder: input.projectFolder,
			projectId,
			localOnly: true,
		} as never);
		return chatId;
	} finally {
		store.close();
	}
}
