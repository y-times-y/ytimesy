import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type Cipher, LocalChatsStore } from "./store.ts";
import { samePairing } from "./store-chats/setup.ts";

const cipher: Cipher = {
	encrypt: async (plain) => `sealed:${Buffer.from(plain).toString("base64")}`,
	decrypt: async (sealed) =>
		Buffer.from(sealed.replace(/^sealed:/, ""), "base64").toString("utf8"),
};
const IDENTITY = "ytdi1.eyJ1IjoiYSJ9.c2lnbmF0dXJl";
const DEVICE = "44444444-4444-4444-8444-444444444444";
const off = { status: "off", running: 0 } as const;
const pairing = {
	deviceId: DEVICE,
	identity: IDENTITY,
	edgeUrl: "https://edge.ytimesy.com",
	expiresAt: 1,
};
let directory: string;

beforeEach(() => {
	directory = fs.mkdtempSync(path.join(os.tmpdir(), "yt-store-auto-"));
});
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

it("pairs by itself unless the person turned this computer off", async () => {
	const store = await LocalChatsStore.open(directory, cipher);
	expect(store.state(off).autoPair).toBe(true);
	await store.pair(pairing);
	// An unpair that is not the person's choice (expired identity, other
	// account) keeps the computer's id, so the page renews it, and auto-pair
	// stays on.
	store.unpair();
	expect(store.state(off)).toMatchObject({
		paired: false,
		autoPair: true,
		lastDeviceId: DEVICE,
	});
	// Turn off is remembered across restarts until the person turns it on.
	store.turnOff();
	expect(
		(await LocalChatsStore.open(directory, cipher)).state(off),
	).toMatchObject({
		paired: false,
		autoPair: false,
		lastDeviceId: DEVICE,
	});
	// Another unpair (a runner rejection) does not undo the person's choice.
	const reopened = await LocalChatsStore.open(directory, cipher);
	reopened.unpair();
	expect(reopened.autoPairs()).toBe(false);
	// Turning it on pairs, which ends the choice.
	await reopened.pair(pairing);
	expect(reopened.state(off)).toMatchObject({ paired: true, autoPair: true });
});

it("a renewed identity is the same pairing (its runner and turns stay); another computer, account or edge is not", () => {
	const identity = (u: string, n: number) =>
		`ytdi1.${Buffer.from(JSON.stringify({ u, n })).toString("base64url")}.sig`;
	const before = { ...pairing, identity: identity("a", 1) };
	expect(samePairing(before, { ...before, identity: identity("a", 2) })).toBe(
		true,
	);
	expect(samePairing(before, { ...before, identity: identity("b", 1) })).toBe(
		false,
	);
	expect(samePairing(before, { ...before, deviceId: "other" })).toBe(false);
	expect(
		samePairing(before, { ...before, edgeUrl: "https://other.example" }),
	).toBe(false);
	expect(samePairing(null, before)).toBe(false);
	expect(samePairing(before, null)).toBe(false);
});

it("ignores a last device id that is not a uuid", async () => {
	fs.writeFileSync(
		path.join(directory, "local-chats.json"),
		JSON.stringify({
			version: 1,
			keys: {},
			folders: [],
			lastDeviceId: "not-a-uuid",
		}),
	);
	expect(
		(await LocalChatsStore.open(directory, cipher)).state(off).lastDeviceId,
	).toBeNull();
});
