/**
 * Test harness: the real DeviceHub Durable Object and route code under
 * miniflare (local workerd), with a counting stand-in for the database. A fake
 * device is a `ws` client; a fake viewer is the web Worker's signed POST. No
 * Cloudflare account, no network beyond localhost.
 */

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { signDeliveryRequest } from "../../../domain/delivery-auth";
import {
	argsDigest,
	DEVICE_HUB_CONNECT_PATH,
	DEVICE_HUB_PATHS,
	type DeviceToHub,
	type HubToDevice,
} from "../../../domain/device-hub-protocol";
import {
	generateTurnBoxKeyPair,
	issueDeviceIdentity,
	issueReadRequest,
} from "../../../domain/turn-box-grant";

export const USER = "user-1";
export const DEVICE = "11111111-1111-4111-8111-111111111111";
export const CHAT = "22222222-2222-4222-8222-222222222222";
const here = path.dirname(fileURLToPath(import.meta.url));

function freePort() {
	return new Promise<number>((resolve, reject) => {
		const probe = net.createServer();
		probe.listen(0, "127.0.0.1", () => {
			const { port } = probe.address() as AddressInfo;
			probe.close(() => resolve(port));
		});
		probe.on("error", reject);
	});
}
export type OpsState = {
	calls: Record<string, number>;
	revoked: Set<string>;
	presence: { userId: string; deviceId: string; [key: string]: unknown }[];
	offline: string[];
	changed: { userId: string; chatId: string }[];
	inbox: {
		id: string;
		chatId: string;
		messageId: string;
		sealed: string;
		createdAt: string;
	}[];
	acked: string[];
};

export type HubOpsOverride = (
	op: string,
	input: Record<string, unknown>,
) => Promise<Record<string, unknown> | undefined>;

export async function startHubHarness(
	options: {
		fast?: boolean;
		/** A real stand-in for the database (the end-to-end stack): answers an op itself, or returns undefined for the counting default. */
		ops?: HubOpsOverride;
		/** The edge key pair the hub trusts (default: a fresh one). */
		keys?: Awaited<ReturnType<typeof generateTurnBoxKeyPair>>;
	} = {},
) {
	const keys = options.keys ?? (await generateTurnBoxKeyPair());
	const secret = "s".repeat(40);
	const state: OpsState = {
		calls: {},
		revoked: new Set(),
		presence: [],
		offline: [],
		changed: [],
		inbox: [],
		acked: [],
	};
	const server = http.createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => {
			body += chunk;
		});
		request.on("end", async () => {
			const op = (request.url ?? "").slice(1);
			const input = body ? JSON.parse(body) : {};
			state.calls[op] = (state.calls[op] ?? 0) + 1;
			if (options.ops) {
				const answered = await options.ops(op, input).catch(() => undefined);
				if (answered !== undefined) {
					response.setHeader("content-type", "application/json");
					return response.end(JSON.stringify(answered));
				}
			}
			let result: unknown = {};
			if (op === "active")
				result = { active: !state.revoked.has(input.deviceId) };
			if (op === "present") {
				state.presence.push(input);
				result = { active: !state.revoked.has(input.deviceId) };
			}
			if (op === "offline") state.offline.push(input.deviceId);
			if (op === "changed") state.changed.push(input);
			if (op === "inbox-list") result = { rows: state.inbox };
			if (op === "inbox-ack") {
				state.acked.push(...input.ids);
				state.inbox = state.inbox.filter((row) => !input.ids.includes(row.id));
				result = { n: input.ids.length };
			}
			response.setHeader("content-type", "application/json");
			response.end(JSON.stringify(result));
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const opsUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

	// The real Worker code under `wrangler dev --local` (workerd on this machine;
	// no Cloudflare account, no remote bindings), on a free high port.
	const port = await freePort();
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "device-hub-test-"));
	const config = path.join(directory, "wrangler.jsonc");
	fs.writeFileSync(
		config,
		JSON.stringify({
			name: "device-hub-test",
			main: path.join(here, "test-worker.ts"),
			compatibility_date: "2026-10-08",
			durable_objects: { bindings: [{ name: "HUB", class_name: "TestHub" }] },
			migrations: [{ tag: "v1", new_sqlite_classes: ["TestHub"] }],
			vars: {
				OPS_URL: opsUrl,
				PUBLIC_KEY: keys.publicKey,
				DELIVERY_SECRET: secret,
				FAST: options.fast ? "1" : "0",
			},
		}),
	);
	const wrangler = path.join(
		here,
		"../../../../node_modules/wrangler/bin/wrangler.js",
	);
	const child: ChildProcess = spawn(
		process.execPath,
		[
			wrangler,
			"dev",
			"--config",
			config,
			"--local",
			"--ip",
			"127.0.0.1",
			"--port",
			String(port),
			"--inspector-port",
			String(await freePort()),
			"--persist-to",
			path.join(directory, "state"),
		],
		{
			cwd: directory,
			stdio: "ignore",
			env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
		},
	);
	/** Wrangler runs its server in child processes, which outlive it on Windows. */
	const stop = (signal: "SIGTERM" | "SIGKILL") => {
		if (process.platform === "win32" && child.pid)
			spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
		else child.kill(signal);
	};
	const url = `http://127.0.0.1:${port}`;
	for (let attempt = 0; ; attempt++) {
		const up = await fetch(`${url}/x`).then(
			() => true,
			() => false,
		);
		if (up) break;
		if (attempt > 240) throw new Error("wrangler dev did not start");
		await new Promise((resolve) => setTimeout(resolve, 250));
	}

	const identity = (userId = USER, deviceId = DEVICE, expiresAt?: number) =>
		issueDeviceIdentity(keys.privateKey, {
			userId,
			deviceId,
			...(expiresAt ? { expiresAt } : {}),
		});

	/** A fake computer: a `ws` client with the hub's frames collected. */
	async function connectDevice(
		input: { userId?: string; deviceId?: string; token?: string } = {},
	) {
		const token = input.token ?? (await identity(input.userId, input.deviceId));
		const socket = new WebSocket(
			`${url.replace("http", "ws")}${DEVICE_HUB_CONNECT_PATH}`,
			{ headers: { authorization: `Bearer ${token}` } },
		);
		const frames: HubToDevice[] = [];
		const pongs: string[] = [];
		let closed: { code: number } | null = null;
		const listeners: (() => void)[] = [];
		socket.on("message", (data) => {
			const text = data.toString();
			if (text === "pong") pongs.push(text);
			else frames.push(JSON.parse(text));
			for (const listener of listeners) listener();
		});
		socket.on("close", (code) => {
			closed = { code };
			for (const listener of listeners) listener();
		});
		const opened = await new Promise<{ ok: boolean; status?: number }>(
			(resolve) => {
				socket.on("open", () => resolve({ ok: true }));
				socket.on("unexpected-response", (_request, response) =>
					resolve({ ok: false, status: response.statusCode ?? 0 }),
				);
				socket.on("error", () => resolve({ ok: false }));
			},
		);
		const waitFor = async <T>(
			find: () => T | undefined | null | false,
			ms = 5_000,
		): Promise<T> => {
			const end = Date.now() + ms;
			for (;;) {
				const found = find();
				if (found) return found;
				if (Date.now() > end) throw new Error("timed out waiting");
				await new Promise<void>((resolve) => {
					const timer = setTimeout(resolve, 20);
					listeners.push(() => {
						clearTimeout(timer);
						resolve();
					});
				});
			}
		};
		return {
			opened,
			frames,
			pongs,
			socket,
			get closed() {
				return closed;
			},
			send: (frame: DeviceToHub | string) =>
				socket.send(typeof frame === "string" ? frame : JSON.stringify(frame)),
			waitFor,
			waitForFrame: <K extends HubToDevice["t"]>(type: K, from = 0) =>
				waitFor(() =>
					frames
						.slice(from)
						.find(
							(frame): frame is Extract<HubToDevice, { t: K }> =>
								frame.t === type,
						),
				),
			waitForClose: () => waitFor(() => closed),
			hello: (extra: Record<string, unknown> = {}) =>
				socket.send(
					JSON.stringify({
						t: "hello",
						running: 0,
						name: "Test computer",
						...extra,
					}),
				),
			close: () => socket.close(1000),
			/** Drops the TCP connection with no close frame (a laptop lid). */
			vanish: () => socket.terminate(),
		};
	}
	/** What the web Worker does: sign the envelope, sign the delivery, POST, return the Response. */
	async function read(input: {
		op: string;
		args?: Record<string, unknown>;
		userId?: string;
		chatId?: string;
		deviceId?: string;
		viewerId?: string;
		viewerLabel?: string;
		expiresAt?: number;
		now?: number;
		/** Send this envelope as is (a replay of an earlier one). */
		envelope?: string;
		signal?: AbortSignal;
	}) {
		const args = input.args ?? {};
		const envelope =
			input.envelope ??
			(await issueReadRequest(
				keys.privateKey,
				{
					userId: input.userId ?? USER,
					chatId: input.chatId ?? CHAT,
					deviceId: input.deviceId ?? DEVICE,
					op: input.op,
					argsDigest: await argsDigest(args),
					viewerId: input.viewerId ?? "viewer-session-1",
					viewerLabel: input.viewerLabel ?? "Safari on iPhone",
					...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
				},
				input.now,
			));
		return post(DEVICE_HUB_PATHS.read, { envelope, args }, input.signal);
	}

	async function post(pathname: string, body: unknown, signal?: AbortSignal) {
		const target = `${url}${pathname}`;
		const text = JSON.stringify(body);
		return fetch(target, {
			method: "POST",
			headers: {
				...(await signDeliveryRequest(secret, "POST", target, text)),
				"content-type": "application/json",
			},
			body: text,
			...(signal ? { signal } : {}),
		});
	}

	return {
		url,
		keys,
		secret,
		state,
		identity,
		connectDevice,
		read,
		post,
		hub: (name: string, body: unknown) => post(name, body),
		notify: (deviceId = DEVICE, why: "turn" | "inbox" | "settings" = "turn") =>
			post(DEVICE_HUB_PATHS.notify, { deviceId, why }),
		hubState: async (deviceId = DEVICE) =>
			(await (await post(DEVICE_HUB_PATHS.state, { deviceId })).json()) as {
				online: boolean;
				reads: number;
				dbOnline: boolean;
				lastPingAgeMs: number | null;
				messages: number;
				dbPresent: number;
				dbOffline: number;
			},
		/** Synchronous: for a process that is exiting (a leaked wrangler outlives its parent). */
		killNow() {
			stop("SIGKILL");
		},
		async dispose() {
			stop("SIGTERM");
			await new Promise((resolve) => setTimeout(resolve, 300));
			stop("SIGKILL");
			fs.rmSync(directory, {
				recursive: true,
				force: true,
				maxRetries: 5,
				retryDelay: 200,
			});
			await new Promise((resolve) => server.close(resolve));
		},
	};
}
export type HubHarness = Awaited<ReturnType<typeof startHubHarness>>;
export type FakeDevice = Awaited<ReturnType<HubHarness["connectDevice"]>>;
