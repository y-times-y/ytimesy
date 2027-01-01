import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type Cipher, LocalChatsStore } from "./store.ts";

const cipher: Cipher = {
	encrypt: async (plain) => `sealed:${Buffer.from(plain).toString("base64")}`,
	decrypt: async (sealed) =>
		Buffer.from(sealed.replace(/^sealed:/, ""), "base64").toString("utf8"),
};
const IDENTITY = "ytdi1.eyJ1IjoiYSJ9.c2lnbmF0dXJl";
const DEVICE = "44444444-4444-4444-8444-444444444444";
let directory: string;

beforeEach(() => {
	directory = fs.mkdtempSync(path.join(os.tmpdir(), "yt-store-"));
});
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

it("keeps the identity and keys sealed on disk and out of the page's state", async () => {
	const store = await LocalChatsStore.open(directory, cipher);
	await store.pair({
		deviceId: DEVICE,
		identity: IDENTITY,
		edgeUrl: "https://edge.ytimesy.com/box/v1",
		expiresAt: 123,
	});
	await store.setKey("anthropic", "  sk-ant-secret  ");
	const raw = fs.readFileSync(path.join(directory, "local-chats.json"), "utf8");
	expect(raw).not.toContain(IDENTITY);
	expect(raw).not.toContain("sk-ant-secret");
	const state = store.state({ status: "running", running: 1 });
	expect(state).toEqual({
		paired: true,
		deviceId: DEVICE,
		lastDeviceId: DEVICE,
		computerKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
		autoPair: true,
		expiresAt: 123,
		runner: "running",
		running: 1,
		providers: ["anthropic"],
		folders: [],
	});
	expect(JSON.stringify(state)).not.toContain("sk-ant");
	// A new process reads the same, unsealed only for the runner.
	const reopened = await LocalChatsStore.open(directory, cipher);
	expect(reopened.device()).toEqual({
		deviceId: DEVICE,
		identity: IDENTITY,
		edgeUrl: "https://edge.ytimesy.com",
		expiresAt: 123,
	});
	expect(reopened.keys()).toEqual({ anthropic: "sk-ant-secret" });
	await reopened.setKey("anthropic", null);
	expect(reopened.keys()).toEqual({});
	reopened.unpair();
	expect(reopened.device()).toBeNull();
});

it("keeps one random computer key across restarts, unpairing and turning off (it names this install to the server, never the person)", async () => {
	const store = await LocalChatsStore.open(directory, cipher);
	const key = store.computerKey();
	expect(key).toMatch(/^[0-9a-f-]{36}$/);
	await store.pair({
		deviceId: DEVICE,
		identity: IDENTITY,
		edgeUrl: "https://edge.ytimesy.com/box/v1",
		expiresAt: 1,
	});
	store.unpair();
	store.turnOff();
	const reopened = await LocalChatsStore.open(directory, cipher);
	expect(reopened.computerKey()).toBe(key);
	expect(reopened.state({ status: "off", running: 0 }).computerKey).toBe(key);
});

it("makes a new computer key when the saved file cannot be read, and never an invalid one", async () => {
	fs.writeFileSync(path.join(directory, "local-chats.json"), "{not json");
	const store = await LocalChatsStore.open(directory, cipher);
	expect(store.computerKey()).toMatch(/^[0-9a-f-]{36}$/);
	fs.writeFileSync(
		path.join(directory, "local-chats.json"),
		JSON.stringify({
			version: 1,
			computerKey: "../etc",
			keys: {},
			folders: [],
		}),
	);
	const other = await LocalChatsStore.open(directory, cipher);
	expect(other.computerKey()).toMatch(/^[0-9a-f-]{36}$/);
});

it("refuses a malformed pairing and a plain-http edge", async () => {
	const store = await LocalChatsStore.open(directory, cipher);
	const pairing = {
		deviceId: DEVICE,
		identity: IDENTITY,
		edgeUrl: "https://edge.ytimesy.com",
		expiresAt: 1,
	};
	await expect(store.pair({ ...pairing, deviceId: "x" })).rejects.toThrow();
	await expect(
		store.pair({ ...pairing, identity: "ytbi1.box.sig" }),
	).rejects.toThrow();
	await expect(
		store.pair({ ...pairing, edgeUrl: "http://edge.evil.test" }),
	).rejects.toThrow(/https/);
	await expect(
		store.pair({ ...pairing, edgeUrl: "http://localhost:8787" }),
	).resolves.toBeUndefined();
});

it("allows only the folders picked here", async () => {
	const store = await LocalChatsStore.open(directory, cipher);
	const picked = store.addFolder(path.join(directory, "code", "app", "."));
	expect(picked).toBe(path.join(directory, "code", "app"));
	expect(store.allows(path.join(directory, "code", "app"))).toBe(true);
	expect(store.allows(path.join(directory, "code"))).toBe(false);
	expect(store.allows("/")).toBe(false);
	store.removeFolder(picked);
	expect(store.allows(picked)).toBe(false);
});

it("allows a folder spelled another way and answers with the folder as stored", async () => {
	const store = await LocalChatsStore.open(directory, cipher);
	const real = fs.realpathSync.native(directory);
	fs.mkdirSync(path.join(real, "code", "app"), { recursive: true });
	fs.symlinkSync(path.join(real, "code"), path.join(real, "link"));
	const picked = store.addFolder(path.join(real, "code", "app"));
	expect(store.allows(path.join(real, "link", "app"))).toBe(true);
	expect(store.allows(`${path.join(real, "link", "app")}/`)).toBe(true);
	expect(store.allowedFolder(path.join(real, "link", "app"))).toBe(picked);
	expect(store.allowedFolder(path.join(real, "code"))).toBeNull();
	// The same folder again under another spelling is not added twice.
	expect(store.addFolder(path.join(real, "link", "app"))).toBe(picked);
	expect(store.folders()).toEqual([picked]);
});

it("answers for a chat's old folder with the folder the person chose instead, until it is removed", async () => {
	const store = await LocalChatsStore.open(directory, cipher);
	const chosen = store.addFolder(path.join(directory, "code", "new-place"));
	const old = path.join(directory, "gone", "old-place");
	expect(store.allows(old)).toBe(false);
	store.addFolderAlias(old, chosen);
	expect(store.allows(old)).toBe(true);
	expect(store.allowedFolder(old)).toBe(chosen);
	// Kept across a restart, and nothing else is allowed by it.
	const reopened = await LocalChatsStore.open(directory, cipher);
	expect(reopened.allowedFolder(old)).toBe(chosen);
	expect(reopened.allows(path.join(directory, "gone"))).toBe(false);
	reopened.removeFolder(chosen);
	expect(reopened.allows(old)).toBe(false);
});

it("answers for the server's opaque folder id with the folder chosen for it, from any directory", async () => {
	const store = await LocalChatsStore.open(directory, cipher);
	const chosen = store.addFolder(path.join(directory, "code", "app"));
	const opaque = "folder:cf1bc40f9ed3de04aaa5dbc4";
	expect(store.allowedFolder(opaque)).toBeNull();
	store.addFolderAlias(opaque, chosen);
	const before = process.cwd();
	process.chdir(os.tmpdir());
	try {
		expect(store.allowedFolder(opaque)).toBe(chosen);
		expect(store.allowedFolder("folder:000000000000000000000000")).toBeNull();
	} finally {
		process.chdir(before);
	}
});

it("refuses an alias to a folder that was not picked here", async () => {
	const store = await LocalChatsStore.open(directory, cipher);
	expect(() =>
		store.addFolderAlias(path.join(directory, "a"), path.join(directory, "b")),
	).toThrow(/not picked/);
});

it("keeps a ChatGPT plan's login sealed, lists its models, and forgets both on sign-out", async () => {
	const store = await LocalChatsStore.open(directory, cipher);
	const login = JSON.stringify({
		auth_mode: "chatgpt",
		tokens: {
			access_token: "a".repeat(3000),
			refresh_token: "r",
			account_id: "x",
		},
	});
	await store.setKey("codex", login);
	store.setPlanModels("codex", [
		{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
		{ id: "", label: "dropped" },
	]);
	const raw = fs.readFileSync(path.join(directory, "local-chats.json"), "utf8");
	expect(raw).not.toContain("a".repeat(100));
	expect(store.keys().codex).toBe(login);
	const state = store.state({ status: "off", running: 0 });
	expect(state.providers).toContain("codex");
	expect(state.planModels).toEqual({
		codex: [{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol" }],
	});
	expect(JSON.stringify(state)).not.toContain("refresh_token");
	// A pasted key stays short; a plan's login may be long.
	await expect(store.setKey("openai", "k".repeat(600))).rejects.toThrow(
		"too long",
	);
	await store.setKey("codex", null);
	expect(store.keys().codex).toBeUndefined();
	expect(store.state({ status: "off", running: 0 }).planModels).toEqual({});
});

it("remembers when a login's models were read, and forgets both with the login", async () => {
	const store = await LocalChatsStore.open(directory, cipher);
	await store.setKey("xai", "xai-key-1234");
	expect(store.planModelsReadAt("xai")).toBe(0);
	store.setPlanModels("xai", [{ id: "grok-5-beta", label: "Grok 5 Beta" }]);
	const again = await LocalChatsStore.open(directory, cipher);
	expect(again.planModelsReadAt("xai")).toBeGreaterThan(0);
	again.forgetPlanModels("xai");
	expect(again.planModelsReadAt("xai")).toBe(0);
	expect(again.state({ status: "off", running: 0 }).planModels).toEqual({});
	expect(again.keys().xai).toBe("xai-key-1234");
});

it("keeps the Fast flag of a plan's model through the store and a reload (the picker's Speed row needs it)", async () => {
	const store = await LocalChatsStore.open(directory, cipher);
	await store.setKey(
		"codex",
		JSON.stringify({
			auth_mode: "chatgpt",
			tokens: { access_token: "a", refresh_token: "r", account_id: "x" },
		}),
	);
	store.setPlanModels("codex", [
		{ id: "gpt-6.2-sol", label: "GPT-6.2 Sol", fast: true },
		{ id: "gpt-6-luna", label: "GPT-6 Luna" },
		{ id: "odd", label: "Odd", fast: "yes" as unknown as boolean },
	]);
	const expected = {
		codex: [
			{ id: "gpt-6.2-sol", label: "GPT-6.2 Sol", fast: true },
			{ id: "gpt-6-luna", label: "GPT-6 Luna" },
			{ id: "odd", label: "Odd" },
		],
	};
	expect(store.state({ status: "off", running: 0 }).planModels).toEqual(
		expected,
	);
	const again = await LocalChatsStore.open(directory, cipher);
	expect(again.state({ status: "off", running: 0 }).planModels).toEqual(
		expected,
	);
});

it("a saved connection that cannot be decrypted is not a connection", async () => {
	await (await LocalChatsStore.open(directory, cipher)).pair({
		deviceId: DEVICE,
		identity: IDENTITY,
		edgeUrl: "https://edge.ytimesy.com/box/v1",
		expiresAt: 123,
	});
	// The same file under another keychain: the sealed identity cannot be read.
	const other: Cipher = {
		encrypt: cipher.encrypt,
		decrypt: async () => {
			throw new Error("Cannot decrypt");
		},
	};
	const state = (await LocalChatsStore.open(directory, other)).state({
		status: "off",
		running: 0,
	});
	expect(state.paired).toBe(false);
	expect(state.deviceId).toBeNull();
	expect(state.message).toContain("could not be read");
});

it("does not list a login this app cannot unseal as connected (the runner would hold no key for it)", async () => {
	const store = await LocalChatsStore.open(directory, cipher);
	await store.setKey("codex", '{"tokens":{}}');
	await store.setKey("anthropic", "sk-ant-secret");
	// The keychain item changed (an update, a copied profile): codex cannot be opened, anthropic can.
	const changed: Cipher = {
		encrypt: cipher.encrypt,
		decrypt: async (sealed) => {
			const plain = await cipher.decrypt(sealed);
			if (plain.startsWith("{")) throw new Error("keychain item changed");
			return plain;
		},
	};
	const reopened = await LocalChatsStore.open(directory, changed);
	expect(reopened.keys()).toEqual({ anthropic: "sk-ant-secret" });
	expect(reopened.state({ status: "off", running: 0 }).providers).toEqual([
		"anthropic",
	]);
});

it("remembers that xAI ended the Grok sign-in, until another login or the person's own removal", async () => {
	const store = await LocalChatsStore.open(directory, cipher);
	await store.setKey("xai", "{}");
	expect(store.grokSignedOut()).toBe(false);
	await store.endGrokSignIn();
	expect(store.keys().xai).toBeUndefined();
	const reopened = await LocalChatsStore.open(directory, cipher);
	expect(reopened.grokSignedOut()).toBe(true);
	await reopened.setKey("openai", "sk-1");
	expect(reopened.grokSignedOut()).toBe(true);
	await reopened.setKey("xai", "xai-1");
	expect(reopened.grokSignedOut()).toBe(false);
	await reopened.setKey("xai", null);
	expect(reopened.grokSignedOut()).toBe(false);
});
