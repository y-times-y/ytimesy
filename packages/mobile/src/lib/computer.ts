import {
	type ComputerListAnswer,
	computerProjects,
	computerThreadRows,
} from "#/domain/computer-sidebar";
import type { ListedModel } from "#/domain/listed-model";
import {
	capabilityModels,
	type ListedComputer,
} from "#/domain/local-capabilities";
import type { SessionItem } from "#/domain/session-item";
import { ApiError, postLines } from "@/lib/api";
import type { Chat, Project } from "@/lib/chats";

/**
 * Threads that live on the person's computer. The server keeps none of them:
 * it relays each question to the computer while that is on
 * (docs/local-execution.md, "The web reads a local-only computer live").
 */
const READ_PATH = "/api/local-live/read";
const COMPUTER_PATH = "/api/local-live/computer";
const LIST_ROWS = 100;
const LIST_PAGES = 5;
/** A message the computer took is in its copy well before this. */
const ARRIVES_MS = 60_000;

export type Computer = ListedComputer & {
	/** "Let my other devices read chats on this computer". */
	readonly remoteReads?: boolean;
};

/** Where a project is, when that is a computer. */
export type ComputerPlace = {
	readonly device: Computer;
	/** The folder a new thread starts in, by the computer's own id for it. */
	readonly folderId?: string;
};

export type ComputerHome = {
	readonly projects: readonly Project[];
	readonly chats: readonly Chat[];
};

const REFUSALS: Readonly<Record<string, string>> = {
	"computer-off": "Your computer is off or ytimesy is not open there.",
	"computer-gone": "This computer is no longer connected to your account.",
	"device-disconnected": "Your computer went offline. Try again.",
	"slow-computer": "Your computer is slow to answer. Try again.",
	"reads-off": "Your computer does not let other devices read its threads.",
	"starts-off":
		"Turn on “Let my other devices start chats here” in ytimesy on your computer.",
	denied: "Your computer did not allow this phone.",
	"not-found": "This thread is no longer on your computer.",
	"no-key": "Your computer is not ready yet. Try again in a moment.",
	busy: "Your computer is busy. Try again in a moment.",
	"rate-limited": "Too many requests. Try again in a moment.",
	"too-large": "That is too long to send to your computer.",
};

/** Carries the code: the sidebar says some of them in its own words. */
export class ComputerRefused extends ApiError {
	constructor(readonly code: string) {
		super(
			"server",
			REFUSALS[code] ?? "Your computer could not do that. Try again.",
		);
	}
}

/** The result in a relayed answer. One without its last line was cut short. */
export function lastLine(text: string): unknown {
	let data: unknown;
	for (const line of text.split("\n")) {
		if (!line) continue;
		const said = JSON.parse(line) as {
			t: string;
			data?: unknown;
			code?: string;
		};
		if (said.t === "result") data = said.data;
		if (said.t === "error") throw new ComputerRefused(said.code ?? "internal");
		if (said.t === "end") return data;
	}
	throw new ApiError("server", "Your computer stopped answering. Try again.");
}

async function ask(path: string, body: object): Promise<unknown> {
	return lastLine(
		await postLines(path, body, (code) => new ComputerRefused(code)),
	);
}

/** Every thread and project of a computer, as the app on it lists them. */
export async function readComputer(device: Computer): Promise<ComputerHome> {
	const list = (cursor?: string) =>
		ask(COMPUTER_PATH, {
			deviceId: device.id,
			op: "list",
			args: { limit: LIST_ROWS, ...(cursor ? { cursor } : {}) },
		}) as Promise<ComputerListAnswer>;
	let answer = await list();
	for (let page = 1; answer.next && page < LIST_PAGES; page++) {
		const { rows, next } = await list(answer.next);
		const { next: _read, ...first } = answer;
		answer = {
			...first,
			rows: [...answer.rows, ...rows],
			...(next ? { next } : {}),
		};
	}
	return computerHome(device, answer);
}

export function computerHome(
	device: Computer,
	answer: ComputerListAnswer,
): ComputerHome {
	const own = computerProjects(device, answer);
	const projects = new Map<string, Project>();
	const chats: Chat[] = [];
	for (const project of own.projects) {
		const folderId = own.places.get(project.id)?.folderId;
		projects.set(project.id, {
			...project,
			computer: { device, ...(folderId ? { folderId } : {}) },
		});
		for (const chat of own.chats.get(project.id) ?? [])
			chats.push({
				...(chat as Omit<Chat, "projectId">),
				projectId: project.id,
			});
	}
	// Threads in a folder that is no project yet: the folder stands for one.
	for (const { project, chat } of computerThreadRows(device, answer)) {
		// Another computer may have a folder of the same name.
		const id = `${project.id}@${device.id}`;
		if (!projects.has(id)) {
			const named = answer.folders.filter(({ name }) => name === project.name);
			const folderId = named.length === 1 ? named[0]?.id : undefined;
			projects.set(id, {
				...project,
				id,
				computer: { device, ...(folderId ? { folderId } : {}) },
			});
		}
		chats.push({ ...(chat as Omit<Chat, "projectId">), projectId: id });
	}
	return { projects: [...projects.values()], chats };
}

type Page = {
	readonly items?: readonly { readonly item: SessionItem }[];
	readonly hasOlderItems?: boolean;
	readonly state?: string;
	readonly restart?: boolean;
	readonly moved?: boolean;
	readonly queued?: readonly SessionItem[];
	readonly model?: string;
};
type Data = Readonly<Record<string, unknown>>;

/** Taken by the computer, not yet in the copy it answers with. */
const onTheWay = new Map<
	string,
	{ readonly item: SessionItem; readonly until: number }
>();

export const modelsOf = ({ device }: ComputerPlace): readonly ListedModel[] =>
	device.capabilities
		? // A message carries no speed there: none is offered.
			capabilityModels(device.capabilities).map(
				({ speeds: _speeds, ...model }) => model,
			)
		: [];

function viewOf(place: ComputerPlace, chatId: string, page: Page) {
	const items = (page.items ?? []).map(({ item }) => item);
	const queued = (page.queued ?? []).map(
		(item) => ({ ...item, queued: true }) as SessionItem,
	);
	const held = [...items, ...queued];
	const sent = onTheWay.get(chatId);
	const waits =
		sent &&
		sent.until > Date.now() &&
		!held.some(({ id }) => id === sent.item.id);
	if (sent && !waits) onTheWay.delete(chatId);
	const turnStatus =
		page.state === "running" || waits
			? "running"
			: page.state === "failed"
				? "failed"
				: items.length
					? "completed"
					: "idle";
	return {
		agentSessionId: chatId,
		models: modelsOf(place),
		listedModelId: page.model ?? "",
		canSend: true,
		turnStatus,
		items: waits ? [...held, sent.item] : held,
		hasOlderItems: page.hasOlderItems === true,
	};
}

/**
 * The server functions a thread's screen calls, answered by the computer that
 * holds the thread, in the shapes the server answers with.
 */
export async function askComputer(
	place: ComputerPlace,
	name: string,
	data: Data,
): Promise<unknown> {
	const deviceId = place.device.id;
	const chatId = data.sessionId as string | undefined;
	const read = async (op: string, args: object = {}) => {
		const answer = await ask(READ_PATH, {
			sessionId: chatId,
			deviceId,
			op,
			args,
		});
		if ((answer as Page | null)?.moved)
			throw new ApiError(
				"server",
				"This thread moved to the cloud. Open it from the sidebar.",
			);
		return answer;
	};
	const tell = (op: string, more: object = {}) =>
		ask(COMPUTER_PATH, {
			deviceId,
			op,
			...(chatId ? { chatId } : {}),
			...more,
		});
	const view = async (id: string) =>
		viewOf(place, id, (await read("page")) as Page);

	switch (name) {
		case "readChat":
			return {
				mode: "full",
				view: chatId
					? await view(chatId)
					: { models: modelsOf(place), listedModelId: "", canSend: true },
			};
		case "olderItems": {
			const page = (await read("page", { beforeId: data.before })) as Page;
			return {
				items: (page.items ?? []).map(({ item }) => item),
				hasOlderItems: page.hasOlderItems === true,
				found: !page.restart,
			};
		}
		case "itemDetail": {
			const found = (await read("detail", { itemId: data.itemId })) as {
				item?: SessionItem;
			} | null;
			return found?.item ? JSON.stringify(found.item) : null;
		}
		case "send": {
			if (data.attachments)
				throw new ApiError(
					"server",
					"Threads on your computer take text only from the phone.",
				);
			if (data.continueOn)
				throw new ApiError("server", "Choose this on your computer.");
			let id = chatId;
			let args: object | undefined;
			if (!id) {
				if (!place.folderId)
					throw new ApiError(
						"server",
						"Start a thread in this folder on your computer.",
					);
				args = {
					newChat: { projectId: data.projectId, folderId: place.folderId },
				};
				id = ((await tell("place", { args })) as { chatId: string }).chatId;
			}
			await tell("send", {
				chatId: id,
				messageId: data.userMessageId,
				payload: {
					v: 1,
					text: data.text,
					modelId: data.modelId,
					...(data.variant ? { variant: data.variant } : {}),
				},
				...(args ? { args } : {}),
			});
			onTheWay.set(id, {
				item: {
					kind: "userMessage",
					id: data.userMessageId,
					text: data.text,
					sending: true,
				} as SessionItem,
				until: Date.now() + ARRIVES_MS,
			});
			// It is sent: a read that fails now is not a message that failed.
			const page = (await ask(READ_PATH, {
				sessionId: id,
				deviceId,
				op: "page",
				args: {},
			}).catch(() => null)) as Page | null;
			const { items, ...rest } = viewOf(place, id, page ?? {});
			return page ? { ...rest, items } : rest;
		}
		case "stop":
			await tell("stop");
			return { agentSessionId: null };
		case "removeQueued":
			return tell("queued", {
				messageId: data.messageId,
				args: { act: "remove" },
			});
		case "releaseQueued":
			return tell("queued", {
				messageId: data.messageId,
				args: { act: "send" },
			});
		default:
			throw new ApiError("server", "Open this thread on your computer.");
	}
}
