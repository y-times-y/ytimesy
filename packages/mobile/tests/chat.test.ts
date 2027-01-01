import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionItem } from "#/domain/session-item";

const mocks = vi.hoisted(() => ({
	call: vi.fn(),
	live: null as null | Record<string, (value?: unknown) => void>,
	ids: 0,
	projects: [] as unknown[],
	askComputer: vi.fn(),
	stored: new Map<string, unknown>(),
	mayReachAi: vi.fn(),
}));
vi.mock("@/lib/api", () => {
	class ApiError extends Error {
		constructor(readonly kind: string, message: string) {
			super(message);
		}
	}
	return { ApiError, call: mocks.call, errorMessage: (error: Error) => error.message };
});
vi.mock("@/lib/computer", () => ({
	askComputer: mocks.askComputer,
	modelsOf: () => [{ id: "local/claude-code/claude-opus-5-5", label: "Claude Opus 5.5" }],
}));
vi.mock("@/lib/haptics", () => ({ haptic: () => undefined }));
vi.mock("@/lib/live", () => ({
	followChat: (_chat: unknown, on: never) => {
		mocks.live = on;
		return () => undefined;
	},
}));
vi.mock("@/lib/storage", () => ({
	readStored: (key: string) => mocks.stored.get(key) ?? null,
	removeStored: (key: string) => mocks.stored.delete(key),
	writeStored: (key: string, value: unknown) => mocks.stored.set(key, value),
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => `message-${++mocks.ids}` }));
vi.mock("@/stores/ai-permission", () => ({ mayReachAi: mocks.mayReachAi }));
vi.mock("@/stores/notifications", () => ({ offerNotifications: () => undefined }));
vi.mock("@/stores/app", () => ({
	noteChat: () => undefined,
	refresh: async () => undefined,
	readComputers: async () => undefined,
	useApp: { getState: () => ({ chats: [], projects: mocks.projects }), subscribe: () => undefined },
}));

const { ApiError } = await import("@/lib/api");
const { chatFor } = await import("@/stores/chat");

const said = (id: string, text = id) => ({ kind: "userMessage", id, text }) as SessionItem;
const model = { id: "gpt", label: "GPT" };
const view = (id: string, more = {}) => ({ agentSessionId: id, models: [model], listedModelId: "gpt", canSend: true, turnStatus: "idle", items: [said("first")], ...more });
/** What the server answers, by function. */
let answers: Record<string, (data: Record<string, unknown>) => unknown>;
let count = 0;

async function opened(more = {}) {
	const id = `thread-${++count}`;
	answers = {
		readChat: () => ({ mode: "full", view: view(id, more) }),
		modelCatalog: ({ provider }) => (provider === "codex" ? [model] : []),
	};
	const chat = chatFor("project", id);
	chat.view();
	await vi.waitFor(() => expect(chat.store.getState().loading).toBe(false));
	await vi.waitFor(() => expect(chat.store.getState().modelsRead).toBe(true));
	return { id, chat, state: () => chat.store.getState() };
}
const shown = (state: { items: readonly SessionItem[] }) => state.items.map(({ id }) => id);
const sent = () => mocks.call.mock.calls.filter(([name]) => name === "send").map(([, data]) => data);

beforeEach(() => {
	mocks.stored.clear();
	mocks.call.mockReset();
	mocks.mayReachAi.mockReset().mockResolvedValue(true);
	mocks.call.mockImplementation(async (name: string, data: never) => answers[name]?.(data));
});

describe("a thread on the phone", () => {
	it("nothing leaves the phone without the permission, and the draft stays", async () => {
		const { chat, state } = await opened();
		mocks.mayReachAi.mockResolvedValue(false);
		chat.setDraft("not yet");
		await chat.sendDraft();
		expect(await chat.send("Continue")).toBe(false);
		expect(sent()).toEqual([]);
		expect(state().draft).toBe("not yet");
		expect(shown(state())).toEqual(["first"]);
	});

	it("a refusal inside an answer leaves the thread and the draft as they were", async () => {
		const { chat, state } = await opened();
		answers.send = () => ({ agentSessionId: null, items: [], connection: { status: "failed", message: "A turn is already running." } });
		chat.setDraft("more");
		await chat.sendDraft();
		expect(shown(state())).toEqual(["first"]);
		expect(state().draft).toBe("more");
		expect(state().refused).toBe("A turn is already running.");
	});

	it("a message whose answer was lost keeps its id when sent again", async () => {
		const { id, chat, state } = await opened();
		answers.send = () => {
			throw new ApiError("offline", "No connection.");
		};
		chat.setDraft("once");
		await chat.sendDraft();
		answers.send = ({ userMessageId }) => view(id, { items: [said("first"), said(String(userMessageId), "once")] });
		await chat.sendDraft();
		const [one, two] = sent();
		expect(two.userMessageId).toBe(one.userMessageId);
		// The same words again later are a new message.
		await chat.send("once");
		expect(sent()[2].userMessageId).not.toBe(one.userMessageId);
		expect(state().draft).toBe("");
	});

	it("a message the server refused is a new one when sent again", async () => {
		const { chat } = await opened();
		answers.send = () => {
			throw new ApiError("server", "Not now.");
		};
		await chat.send("again");
		await chat.send("again");
		expect(sent()[1].userMessageId).not.toBe(sent()[0].userMessageId);
	});

	it("a message that arrived after all leaves the composer", async () => {
		const { chat, state } = await opened();
		answers.send = () => {
			throw new ApiError("offline", "No connection.");
		};
		chat.setDraft("once");
		await chat.sendDraft();
		expect(state().draft).toBe("once");
		mocks.live?.progress?.({ sessionId: state().sessionId, turnStatus: "running", items: [said("first"), said(sent()[0].userMessageId, "once")], hasOlderItems: false });
		expect(state().draft).toBe("");
		expect(state().refused).toBeNull();
		expect(state().items).toHaveLength(2);
	});

	it("an empty answer does not blank the thread", async () => {
		const { chat, state } = await opened();
		answers.readChat = () => ({ mode: "full", view: { agentSessionId: null, items: [], canSend: false } });
		chat.recheck();
		await new Promise((done) => setTimeout(done, 20));
		expect(shown(state())).toEqual(["first"]);
	});

	it("a deleted thread says so", async () => {
		const { chat, state } = await opened();
		answers.readChat = () => {
			throw new ApiError("server", "Session is not in this project.");
		};
		chat.recheck();
		await vi.waitFor(() => expect(state().error).toBe("This thread is no longer available."));
	});

	it("keeps its own model when it is no longer listed", async () => {
		const { chat } = await opened({ listedModelId: "claude-code/old-model" });
		expect(chat.selectedModel()).toEqual({ id: "claude-code/old-model", label: "old-model" });
	});

	it("says it is stopping until the turn has stopped", async () => {
		const { id, chat, state } = await opened({ turnStatus: "running" });
		answers.stop = () => view(id, { turnStatus: "running" });
		await chat.stop();
		expect(state().stopping).toBe(true);
		mocks.live?.progress?.({ sessionId: id, turnStatus: "idle", items: [said("first")], hasOlderItems: false });
		expect(state().stopping).toBe(false);
	});

	it("keeps why an action failed through the next read", async () => {
		const { chat, state } = await opened();
		answers.releaseQueued = () => {
			throw new Error("That message could not be sent.");
		};
		await chat.sendQueuedNow("queued");
		expect(state().refused).toBe("That message could not be sent.");
	});

	it("a new thread starts with the model last picked", async () => {
		const { chat } = await opened();
		const fable = { id: "claude-code/fable", label: "Fable" };
		answers.modelCatalog = ({ provider }) => (provider === "codex" ? [model] : [fable]);
		chat.recheck();
		await vi.waitFor(() => expect(chat.store.getState().sections).toHaveLength(2));
		chat.pickModel(fable.id);
		answers.readChat = () => ({ mode: "full", view: { models: [model], listedModelId: "", canSend: true } });
		const next = chatFor("another", null);
		next.view();
		await vi.waitFor(() => expect(next.store.getState().sections).toHaveLength(2));
		expect(next.selectedModel()?.id).toBe(fable.id);
		// A thread already open keeps its own.
		expect(chatFor("another", "elsewhere").store.getState().modelId).toBeNull();
	});

	it("a new thread's first message carries the machine size picked for it, later ones none", async () => {
		answers = {
			readChat: () => ({ mode: "full", view: { ...view("made"), agentSessionId: null } }),
			modelCatalog: () => [model],
			send: () => view("made"),
		};
		const chat = chatFor("sized", null);
		const leave = chat.view();
		await vi.waitFor(() => expect(chat.store.getState().modelsRead).toBe(true));
		const before = sent().length;
		await chat.pickMachine("large");
		await chat.send("go");
		await chat.send("more");
		const [first, second] = sent().slice(before);
		expect(first).toMatchObject({ createNew: true, machineSize: "large" });
		expect(second).not.toHaveProperty("machineSize");
		leave();
	});

	it("a thread at work asks for a larger machine, and says why it did not get it", async () => {
		const { id, chat, state } = await opened();
		const asked = vi.fn(() => ({ problem: null as string | null }));
		answers.resizeMachine = asked;
		await chat.pickMachine("large");
		expect(asked).toHaveBeenCalledWith({ projectId: "project", sessionId: id, size: "large" });
		expect(state()).toMatchObject({ machineSize: "large", growingTo: null, refused: null });
		asked.mockReturnValue({ problem: "It is starting." });
		await chat.pickMachine("extra-large");
		expect(state()).toMatchObject({ machineSize: "large", growingTo: null, refused: "It is starting." });
	});

	it("says the thread's own machine is waking", async () => {
		const { id, state } = await opened();
		mocks.live?.progress?.({ sessionId: id, turnStatus: "running", phase: "workspace", waking: true, items: [], hasOlderItems: false });
		expect(state().phase).toBe("waking");
	});

	it("a waiting message says it is being sent as soon as Send now is tapped", async () => {
		const { chat, state } = await opened({ items: [said("first"), { ...said("waiting", "and in blue"), queued: true }] });
		const released = () => state().items.map((item) => (item as { released?: true }).released);
		let answer = () => {};
		answers.releaseQueued = () => new Promise<void>((done) => (answer = done));
		const sent = chat.sendQueuedNow("waiting");
		expect(released()).toEqual([undefined, true]);
		answer();
		await sent;
	});

	it("a message behind a running turn waits on the message box, not in the thread", async () => {
		const { chat, state } = await opened({ turnStatus: "running" });
		let answer = () => {};
		answers.send = () => new Promise((_done, fail) => (answer = () => fail(new Error("Refused"))));
		chat.setDraft("and in blue");
		const sent = chat.sendDraft();
		await vi.waitFor(() => expect(state().items).toHaveLength(2));
		expect(state().items[1]).toMatchObject({ text: "and in blue", queued: true, sending: true });
		expect(state().rows).toHaveLength(1);
		answer();
		await sent;
	});

	it("a refused Send now can be tapped again", async () => {
		const { chat, state } = await opened({ items: [{ ...said("waiting", "and in blue"), queued: true }] });
		answers.releaseQueued = () => {
			answers.readChat = () => {
				throw new Error("Offline");
			};
			throw new Error("That message could not be sent.");
		};
		await chat.sendQueuedNow("waiting");
		expect(state().items[0]).toMatchObject({ queued: true, released: undefined });
	});

	it("a waiting message goes back to the composer to be edited", async () => {
		const { id, chat, state } = await opened({ items: [said("first"), { ...said("waiting", "old words"), queued: true }] });
		answers.removeQueued = () => {
			answers.readChat = () => ({ mode: "full", view: view(id) });
		};
		await chat.editQueued("waiting", "old words");
		expect(state().draft).toBe("old words");
		expect(shown(state())).toEqual(["first"]);
	});

	it("a waiting message the agent took first is not written a second time", async () => {
		const { chat, state } = await opened({ items: [said("first"), said("waiting", "old words")] });
		await chat.editQueued("waiting", "old words");
		expect(state().draft).toBe("");
	});
});

describe("a thread on the person's computer", () => {
	const place = { device: { id: "mac", name: "MacBook", online: true, capabilities: null }, folderId: "folder" };
	const own = { id: "local/claude-code/claude-opus-5-5", label: "Claude Opus 5.5" };
	async function onComputer() {
		const id = `computer-${++count}`;
		mocks.projects = [{ id: "shop", computer: place }];
		answers = { readChat: () => ({ mode: "full", view: view(id, { models: [own], listedModelId: own.id }) }) };
		mocks.askComputer.mockReset();
		mocks.askComputer.mockImplementation(async (_place: unknown, name: string, data: never) => answers[name]?.(data));
		const chat = chatFor("shop", id);
		const leave = chat.view();
		await vi.waitFor(() => expect(chat.store.getState().loading).toBe(false));
		return { id, chat, leave, state: () => chat.store.getState() };
	}

	it("asks only the computer, and offers its models", async () => {
		const { chat, leave, state } = await onComputer();
		await vi.waitFor(() => expect(state().sections).toHaveLength(1));
		expect(state().sections[0]).toMatchObject({ caption: "On MacBook", mark: "anthropic" });
		expect(chat.selectedModel()?.id).toBe(own.id);
		answers.send = () => view(chat.store.getState().sessionId ?? "", { turnStatus: "running" });
		await chat.send("go");
		await chat.detail("computer", "step");
		expect(mocks.call).not.toHaveBeenCalled();
		leave();
	});

	it("keeps its messages when the computer goes off, and says it is reconnecting", async () => {
		const { chat, leave, state } = await onComputer();
		answers.readChat = () => {
			throw new Error("Your computer is off.");
		};
		// Its list is gone by then too.
		mocks.projects = [];
		chat.recheck();
		await vi.waitFor(() => expect(state().connected).toBe(false));
		expect(shown(state())).toEqual(["first"]);
		expect(mocks.call).not.toHaveBeenCalled();
		leave();
	});

	it("a sent message whose read back failed leaves the thread whole", async () => {
		const { id, chat, leave, state } = await onComputer();
		answers.send = () => ({ agentSessionId: id, turnStatus: "running", canSend: true });
		answers.readChat = () => {
			throw new Error("Slow.");
		};
		await chat.send("go");
		expect(state().items).toHaveLength(2);
		expect(state().turnStatus).toBe("running");
		leave();
	});

	it("a model picked there is not the cloud's next pick", async () => {
		const { chat, leave } = await onComputer();
		chat.pickModel(own.id);
		expect(mocks.stored.has("picked-model")).toBe(false);
		leave();
		mocks.projects = [];
	});
});
