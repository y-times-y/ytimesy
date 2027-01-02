import { generateKeyPairSync, verify } from "node:crypto";
import { expect, it } from "vitest";
import { applePushKey, updateLiveBox } from "./apple-push";

const { privateKey, publicKey } = generateKeyPairSync("ec", {
	namedCurve: "P-256",
});
const key = {
	teamId: "TEAM",
	keyId: "KEY",
	privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};
const answer =
	(status: number, reason = "") =>
	async () => ({ status, text: reason && JSON.stringify({ reason }) });

it("needs the team and both parts of the key", () => {
	const env = {
		APPLE_TEAM_ID: "t",
		APPLE_PUSH_KEY_ID: "k",
		APPLE_PUSH_PRIVATE_KEY: "p",
	};
	expect(applePushKey(env)).toEqual({
		teamId: "t",
		keyId: "k",
		privateKey: "p",
	});
	expect(applePushKey({ ...env, APPLE_PUSH_KEY_ID: "" })).toBeNull();
});

it("sends what the box shows, signed with our key", async () => {
	const sent: [string, Record<string, string>, string][] = [];
	const props = { title: "1 working" };
	await updateLiveBox(
		key,
		"abcd",
		{ name: "Agents", props },
		async (...all) => {
			sent.push(all);
			return { status: 200, text: "" };
		},
	);
	const [path, headers, body] = sent[0] ?? ["", {}, "{}"];
	expect(path).toBe("/3/device/abcd");
	expect(headers).toMatchObject({
		"apns-push-type": "liveactivity",
		"apns-topic": "com.ytimesy.app.push-type.liveactivity",
	});
	expect(JSON.parse(body)).toEqual({
		aps: {
			timestamp: expect.any(Number),
			event: "update",
			"content-state": { name: "Agents", props: JSON.stringify(props) },
		},
	});
	const [head, claims, signature] = String(headers.authorization)
		.replace("bearer ", "")
		.split(".");
	expect(
		verify(
			"sha256",
			Buffer.from(`${head}.${claims}`),
			{ key: publicKey, dsaEncoding: "ieee-p1363" },
			Buffer.from(String(signature), "base64url"),
		),
	).toBe(true);
	expect(
		JSON.parse(Buffer.from(String(claims), "base64url").toString()),
	).toEqual({ iss: "TEAM", iat: expect.any(Number) });
});

it("ends the box at the time it is given", async () => {
	let body = "";
	await updateLiveBox(
		key,
		"abcd",
		{ name: "Agents", props: {}, leavesAt: 1_800_000_000_500 },
		async (_path, _headers, text) => {
			body = text;
			return { status: 200, text: "" };
		},
	);
	expect(JSON.parse(body).aps).toMatchObject({
		event: "end",
		"dismissal-date": 1_800_000_000,
	});
});

it("tells a box that is gone from a refusal of ours", async () => {
	const box = { name: "Agents", props: {} };
	expect(await updateLiveBox(key, "a", box, answer(200))).toBe(true);
	expect(await updateLiveBox(key, "a", box, answer(410, "Unregistered"))).toBe(
		false,
	);
	expect(
		await updateLiveBox(key, "a", box, answer(400, "BadDeviceToken")),
	).toBe(false);
	await expect(
		updateLiveBox(key, "a", box, answer(403, "InvalidProviderToken")),
	).rejects.toThrow("403");
});
