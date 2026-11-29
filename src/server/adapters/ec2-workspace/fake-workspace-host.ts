import { verify } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
	runnerPublicKey,
	runnerSignedMaterial,
} from "../../../../infra/claude-runner-box/server.mjs";

/**
 * An in-process "workspace host v1" for contract tests: the real protocol's
 * routes, signature check (runnerSignedMaterial over method, target, expiry,
 * body hash and nonce; 5-minute expiry; single-use nonces) and JSON shapes,
 * over an in-memory filesystem. Exec understands only `printf %s <text>` and
 * `exit <code>`; anything else exits 0 with the command echoed, unless the
 * test's `answerExec` answers it (a host-made checkout, say).
 */
export type FakeExecResult = {
	readonly stdout: string;
	readonly stderr: string;
	readonly exitCode: number;
};

type FakeWorkspace = {
	state: "running" | "paused";
	cpu: number;
	memoryMiB: number;
	files: Map<string, string>;
};

export type FakeWorkspaceHost = {
	readonly url: string;
	readonly workspaces: Map<string, FakeWorkspace>;
	/** Every create request's body, in order (a retried create included). */
	readonly created: Record<string, unknown>[];
	/** Every exec request, in order. */
	readonly executed: { workspace: string; command: string }[];
	readonly refused: string[];
	close: () => Promise<void>;
};

export async function startFakeWorkspaceHost(input: {
	readonly publicKey: string;
	readonly capacity?: number;
	readonly now?: () => number;
	/** A test's own answer to an exec; undefined falls back to the built-in one. */
	readonly answerExec?: (
		workspace: string,
		command: string,
	) => FakeExecResult | undefined;
}): Promise<FakeWorkspaceHost> {
	const key = runnerPublicKey(input.publicKey);
	const now = input.now ?? Date.now;
	const capacity = input.capacity ?? 4;
	const seen = new Map<string, number>();
	const workspaces = new Map<string, FakeWorkspace>();
	const refused: string[] = [];
	const created: Record<string, unknown>[] = [];
	const executed: { workspace: string; command: string }[] = [];

	const authorized = (
		method: string,
		target: string,
		headers: Record<string, string | string[] | undefined>,
		body: string,
	) => {
		const expires = String(headers["x-ytimesy-delivery-expires"] ?? "");
		const nonce = String(headers["x-ytimesy-runner-nonce"] ?? "");
		const signature = String(
			headers["x-ytimesy-runner-signature-ed25519"] ?? "",
		);
		const at = now();
		if (
			!/^\d{13}$/.test(expires) ||
			Number(expires) <= at ||
			Number(expires) > at + 5 * 60_000 + 5_000
		)
			return false;
		if (!nonce || seen.has(nonce)) return false;
		const material = runnerSignedMaterial(method, target, expires, nonce, body);
		if (
			!verify(
				null,
				Buffer.from(material),
				key,
				Buffer.from(signature, "base64"),
			)
		)
			return false;
		for (const [old, until] of seen) if (until <= at) seen.delete(old);
		seen.set(nonce, Number(expires));
		return true;
	};

	const exec = (workspace: string, command: string): FakeExecResult => {
		executed.push({ workspace, command });
		const answered = input.answerExec?.(workspace, command);
		if (answered) return answered;
		const printed = /^printf %s (.*)$/s.exec(command);
		if (printed) return { stdout: printed[1] ?? "", stderr: "", exitCode: 0 };
		const exit = /^exit (\d+)$/.exec(command);
		if (exit) return { stdout: "", stderr: "", exitCode: Number(exit[1]) };
		return { stdout: command, stderr: "", exitCode: 0 };
	};

	const server: Server = createServer(async (request, response) => {
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk as Buffer);
		const body = Buffer.concat(chunks).toString("utf8");
		const reply = (status: number, value: unknown) => {
			response.writeHead(status, { "content-type": "application/json" });
			response.end(JSON.stringify(value));
		};
		const method = request.method ?? "GET";
		const target = request.url ?? "/";
		if (!authorized(method, target, request.headers, body)) {
			refused.push(`${method} ${target}`);
			return reply(401, { error: "unauthorized" });
		}
		const json = (body ? JSON.parse(body) : {}) as Record<string, unknown>;
		if (method === "GET" && target === "/health")
			return reply(200, {
				ok: true,
				version: "fake-1",
				workspaces: workspaces.size,
				capacity,
				freeSlots: Math.max(0, capacity - workspaces.size),
				runtime: "runc",
			});
		if (method === "POST" && target === "/v1/workspaces") {
			created.push(json);
			const id = String(json.id ?? "");
			if (!/^[a-z0-9-]{8,64}$/.test(id)) return reply(400, { error: "bad id" });
			if (!workspaces.has(id)) {
				if (workspaces.size >= capacity)
					return reply(503, { error: "host full" });
				workspaces.set(id, {
					state: "running",
					cpu: Number(json.cpu),
					memoryMiB: Number(json.memoryMiB),
					files: new Map(),
				});
			}
			return reply(201, { id, state: "running" });
		}
		const match = /^\/v1\/workspaces\/([a-z0-9-]+)(?:\/([a-z]+))?$/.exec(
			target,
		);
		const id = match?.[1] ?? "";
		const action = match?.[2];
		const workspace = workspaces.get(id);
		if (method === "DELETE" && match && !action) {
			workspaces.delete(id);
			return reply(200, { ok: true });
		}
		if (method === "GET" && match && !action)
			return reply(
				200,
				workspace
					? {
							id,
							state: workspace.state,
							cpu: workspace.cpu,
							memoryMiB: workspace.memoryMiB,
						}
					: { id, state: "missing", cpu: 0, memoryMiB: 0 },
			);
		if (!workspace) return reply(404, { error: `no such workspace ${id}` });
		if (method !== "POST") return reply(405, { error: "method" });
		if (action === "pause") {
			workspace.state = "paused";
			return reply(200, { state: "paused" });
		}
		if (
			action === "resume" ||
			action === "exec" ||
			action === "read" ||
			action === "write"
		)
			workspace.state = "running";
		if (action === "resume") return reply(200, { state: "running" });
		if (action === "exec")
			return reply(200, {
				...exec(id, String(json.command)),
				timedOut: false,
				truncated: false,
			});
		if (action === "read") {
			const value = workspace.files.get(String(json.path));
			return reply(200, { base64: value ?? null });
		}
		if (action === "write") {
			workspace.files.set(String(json.path), String(json.base64));
			return reply(200, { ok: true });
		}
		if (action === "fork") {
			const newId = String(json.newId ?? "");
			workspaces.set(newId, {
				...workspace,
				state: "running",
				files: new Map(workspace.files),
			});
			return reply(201, { id: newId, state: "running" });
		}
		if (action === "checkpoint")
			return reply(200, { commit: null, pushed: false });
		return reply(404, { error: "no route" });
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}`,
		workspaces,
		created,
		executed,
		refused,
		close: () => new Promise((resolve) => server.close(() => resolve())),
	};
}
