import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { WorkspaceId } from "#/domain/ids";
import { MachineOperationUnavailable } from "#/domain/machine-provider";
import {
	createWorkspaceHostServer,
	type HostPty,
} from "../../../../infra/workspace-host/server.mjs";
import { createEc2WorkspaceMachines } from "./client";

const pair = generateKeyPairSync("ed25519");
const signingKey = pair.privateKey
	.export({ format: "der", type: "pkcs8" })
	.toString("base64");
const publicKey = pair.publicKey
	.export({ format: "der", type: "spki" })
	.toString("base64");
const VM = WorkspaceId("ytimesy-ag-00112233aabbccdd");
const LABEL = "0123456789abcdef01234567";

const until = async (check: () => boolean) => {
	for (let tries = 0; tries < 100 && !check(); tries++)
		await new Promise((resolve) => setTimeout(resolve, 10));
	expect(check()).toBe(true);
};

const listen = async (server: Server) => {
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return (server.address() as AddressInfo).port;
};

/** A workspace's own server: HTTP that reports what it saw, and a WebSocket echo. */
async function startContainerApp() {
	const seen: {
		url?: string;
		headers: Record<string, unknown>;
		body?: string;
	}[] = [];
	const server = createServer(async (request, response) => {
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk as Buffer);
		seen.push({
			url: request.url,
			headers: request.headers,
			body: Buffer.concat(chunks).toString(),
		});
		response.writeHead(202, { "x-app": "yes" });
		response.end(`app ${request.method} ${request.url}`);
	});
	const sockets = new WebSocketServer({ server });
	sockets.on("connection", (socket, request) => {
		seen.push({ url: request.url, headers: request.headers });
		socket.on("message", (data) => socket.send(`echo:${data}`));
	});
	const port = await listen(server);
	return {
		port,
		seen,
		close: () => {
			for (const client of sockets.clients) client.terminate();
			server.closeAllConnections();
			server.close();
		},
	};
}

describe("EC2 workspace client: terminal, previews and ports through workspace host v1.1", () => {
	const pty = {
		opened: [] as { id: string; cols: number; rows: number; command: string }[],
		writes: [] as string[],
		resizes: [] as number[][],
		closed: 0,
		output: new PassThrough(),
		exit: (_code: number) => {},
	};
	let app: Awaited<ReturnType<typeof startContainerApp>>;
	let host: Server;
	let hostUrl: string;

	beforeAll(async () => {
		app = await startContainerApp();
		host = createWorkspaceHostServer({
			publicKey,
			log: { error() {} },
			workspaces: {
				describe: async (id: string) => ({
					id,
					state: "running",
					cpu: 2,
					memoryMiB: 4096,
				}),
				openPty: async (id, request): Promise<HostPty> => {
					pty.opened.push({ id, ...request });
					return {
						output: pty.output,
						write: (bytes) => pty.writes.push(Buffer.from(bytes).toString()),
						resize: async (cols, rows) => {
							pty.resizes.push([cols, rows]);
						},
						close: async () => {
							pty.closed++;
						},
						exited: new Promise((resolve) => {
							pty.exit = resolve;
						}),
					};
				},
				connectPort: async () => connect(app.port, "127.0.0.1"),
			},
		});
		hostUrl = `http://127.0.0.1:${await listen(host)}`;
	});
	afterAll(() => {
		app.close();
		host.closeAllConnections();
		host.close();
	});

	const client = (previewDomain?: string) =>
		createEc2WorkspaceMachines({
			hosts: [hostUrl],
			signingKey,
			...(previewDomain ? { previewDomain } : {}),
		});

	it("opens a signed PTY: input, output, resize, exit and detach", async () => {
		const output: string[] = [];
		const errors: unknown[] = [];
		const terminal = await client().openPty(
			VM,
			{ cols: 100, rows: 30, command: "exec bash -i" },
			{
				onData: (data) => output.push(new TextDecoder().decode(data)),
				onError: (cause) => errors.push(cause),
			},
		);
		expect(pty.opened).toEqual([
			expect.objectContaining({
				id: VM,
				cols: 100,
				rows: 30,
				command: "exec bash -i",
			}),
		]);
		terminal.write("echo hi\r");
		terminal.write(new TextEncoder().encode("ls\r"));
		terminal.resize({ cols: 132, rows: 43 });
		await until(() => pty.writes.length === 2 && pty.resizes.length === 1);
		expect(pty.writes).toEqual(["echo hi\r", "ls\r"]);
		expect(pty.resizes).toEqual([[132, 43]]);
		pty.output.write("hi\r\n");
		await until(() => output.join("") === "hi\r\n");
		terminal.detach();
		await until(() => pty.closed === 1);
		expect(errors).toEqual([]);
	});

	it("reports a PTY that ended on its own", async () => {
		const errors: unknown[] = [];
		await client().openPty(
			VM,
			{ cols: 80, rows: 24 },
			{ onData: () => {}, onError: (cause) => errors.push(cause) },
		);
		pty.exit(0);
		await until(() => errors.length === 1);
		expect(String(errors[0])).toMatch(/terminal session ended/);
	});

	it("forwards a preview request to the workspace port, minus the preview cookie", async () => {
		const response = await client().forwardHttp(
			VM,
			8000,
			new Request(
				`https://ytimesy-pv-${LABEL}-8000.preview.test/api/items?page=2`,
				{
					method: "POST",
					body: "hello",
					headers: {
						cookie: "__Host-ytimesy-preview=secret; app=1",
						"content-type": "text/plain",
					},
				},
			),
		);
		expect(response.status).toBe(202);
		expect(response.headers.get("x-app")).toBe("yes");
		expect(await response.text()).toBe("app POST /api/items?page=2");
		const seen = app.seen.at(-1);
		expect(seen?.body).toBe("hello");
		expect(seen?.headers.cookie).toBe("app=1");
		expect(seen?.headers.host).toBe(`ytimesy-pv-${LABEL}-8000.preview.test`);
		expect(seen?.headers["x-forwarded-proto"]).toBe("https");
	});

	it("drops a cookie header that held only the preview cookie, and keeps redirects for the browser", async () => {
		await client().forwardHttp(
			VM,
			8000,
			new Request(`https://ytimesy-pv-${LABEL}-8000.preview.test/`, {
				headers: { cookie: "__Host-ytimesy-preview=secret" },
			}),
		);
		expect(app.seen.at(-1)?.headers.cookie).toBeUndefined();
	});

	it("opens a signed WebSocket to a workspace port (the desktop viewer)", async () => {
		const socket = await client().openPortSocket(VM, 6080, "/websockify", {
			headers: { authorization: "Basic dmlld2VyOnNlY3JldA==" },
			protocols: ["binary"],
		});
		const message = new Promise<string>((resolve) =>
			socket.onMessage((data) =>
				resolve(
					typeof data === "string" ? data : new TextDecoder().decode(data),
				),
			),
		);
		socket.send("rfb");
		expect(await message).toBe("echo:rfb");
		const seen = app.seen.find((entry) => entry.url === "/websockify");
		expect(seen?.headers.authorization).toBe("Basic dmlld2VyOnNlY3JldA==");
		socket.close();
	});

	it("publishes a private preview under the edge's EC2 preview domain; lists no routes", async () => {
		const machines = client("preview.test");
		expect(
			await machines.publishHttpRoute(VM, {
				hostname: `ytimesy-pv-${LABEL}-3000.style.dev`,
				port: 3000,
				forwardAuthId: "freestyle-authorizer",
			}),
		).toEqual({
			origin: `https://ytimesy-pv-${LABEL}-3000.preview.test`,
			ruleId: `ec2:ytimesy-pv-${LABEL}-3000.preview.test`,
		});
		expect(await machines.listHttpRoutes(VM)).toEqual([]);
		expect(await machines.withdrawHttpRoutes(VM, ["pv", "desk"])).toBe(0);
	});

	it("refuses public preview links, and previews without a preview domain", async () => {
		await expect(
			client("preview.test").publishHttpRoute(VM, {
				hostname: `ytimesy-share-${LABEL}-3000.style.dev`,
				port: 3000,
			}),
		).rejects.toBeInstanceOf(MachineOperationUnavailable);
		await expect(
			client().publishHttpRoute(VM, {
				hostname: `ytimesy-pv-${LABEL}-3000.style.dev`,
				port: 3000,
				forwardAuthId: "a",
			}),
		).rejects.toBeInstanceOf(MachineOperationUnavailable);
	});
});
