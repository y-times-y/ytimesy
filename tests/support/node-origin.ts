import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

import { applyMigrationSql } from "./apply-migrations";

export const REPOSITORY = resolve(import.meta.dirname, "../..");

/** Builds `.output/` unless a build of this checkout's sources already exists. */
export function buildNodeOrigin() {
	if (process.env.YTIMESY_NODE_ORIGIN_PREBUILT === "1") return;
	const built = spawnSync("pnpm", ["build:node"], {
		cwd: REPOSITORY,
		encoding: "utf8",
		env: { ...process.env, YTIMESY_BUILD_ID: "node-origin-test" },
	});
	if (built.status !== 0)
		throw new Error(`build:node failed\n${built.stdout}\n${built.stderr}`);
}

export async function freePort() {
	return new Promise<number>((resolvePort, reject) => {
		const probe = createServer();
		probe.once("error", reject);
		probe.listen(0, "127.0.0.1", () => {
			const { port } = probe.address() as { port: number };
			probe.close(() => resolvePort(port));
		});
	});
}

/** A Postgres on a local port with every migration applied (PGlite behind a socket server). */
export async function startTestDatabase() {
	const db = new PGlite();
	for (const role of ["anon", "authenticated", "service_role"])
		await db.exec(`create role ${role} nologin`);
	const directory = join(REPOSITORY, "supabase/migrations");
	for (const file of readdirSync(directory)
		.filter((entry) => /^\d{14}_.+\.sql$/.test(entry))
		.sort())
		await applyMigrationSql(db, readFileSync(join(directory, file), "utf8"));
	const port = await freePort();
	const server = new PGLiteSocketServer({
		db,
		port,
		host: "127.0.0.1",
		maxConnections: 8,
	});
	await server.start();
	return {
		db,
		url: `postgres://postgres:postgres@127.0.0.1:${port}/postgres`,
		async stop() {
			await server.stop();
			// The socket server detaches its connections on the next tick.
			await new Promise((done) => setTimeout(done, 100));
			await db.close();
		},
	};
}

const BETTER_AUTH_SECRET = "node-origin-test-secret-0123456789abcdef";

/**
 * A signed-in user without the sign-in ceremony: the user and session rows,
 * and the signed session cookie Better Auth issues (`<token>.<base64 HMAC>`).
 */
export async function seedSession(db: PGlite, label: string) {
	const id = `user-${label}`;
	const token = `token-${label}-${"x".repeat(24)}`;
	await db.query(
		`insert into auth_user (id, name, email, "emailVerified") values ($1, $2, $3, true)`,
		[id, label, `${label}@example.com`],
	);
	await db.query(
		`insert into auth_session (id, "expiresAt", token, "updatedAt", "userId")
		 values ($1, now() + interval '1 day', $2, now(), $3)`,
		[`session-${label}`, token, id],
	);
	const signature = createHmac("sha256", BETTER_AUTH_SECRET)
		.update(token)
		.digest("base64");
	return {
		userId: id,
		token,
		email: `${label}@example.com`,
		cookie: `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`,
	};
}

export type RunningOrigin = {
	port: number;
	url: string;
	child: ChildProcess;
	output(): string;
	stop(signal?: NodeJS.Signals): Promise<{ code: number | null }>;
};

/** Runs `node .output/server/index.mjs` the way production does. */
export async function startNodeOrigin(
	databaseUrl: string,
	extra: Record<string, string> = {},
): Promise<RunningOrigin> {
	const entry = join(REPOSITORY, ".output/server/index.mjs");
	if (!existsSync(entry)) throw new Error("Run buildNodeOrigin first.");
	const port = await freePort();
	const appUrl = `http://127.0.0.1:${port}`;
	let text = "";
	const child = spawn(process.execPath, [entry], {
		cwd: REPOSITORY,
		env: {
			PATH: process.env.PATH ?? "",
			PORT: String(port),
			HOST: "127.0.0.1",
			DATABASE_URL: databaseUrl,
			// The test database has no TLS; production leaves this unset (verify-full).
			YTIMESY_DATABASE_VIA_HYPERDRIVE: "1",
			DATABASE_POOL_MAX: "4",
			APP_URL: appUrl,
			BETTER_AUTH_SECRET,
			GITHUB_OAUTH_CLIENT_ID: "test",
			GITHUB_OAUTH_CLIENT_SECRET: "test",
			GITHUB_APP_CLIENT_ID: "test",
			GITHUB_APP_CLIENT_SECRET: "test",
			GITHUB_APP_SLUG: "test",
			YTIMESY_USER_HUB_USERS: "*",
			YTIMESY_SHUTDOWN_GRACE_MS: "2000",
			...extra,
		},
	});
	child.stdout?.on("data", (chunk) => {
		text += String(chunk);
	});
	child.stderr?.on("data", (chunk) => {
		text += String(chunk);
	});
	const exited = new Promise<{ code: number | null }>((done) =>
		child.once("exit", (code) => done({ code })),
	);
	const deadline = Date.now() + 60_000;
	for (;;) {
		if (child.exitCode !== null)
			throw new Error(`Origin exited at boot:\n${text}`);
		try {
			const response = await fetch(`${appUrl}/healthz`);
			if (response.status === 200) break;
		} catch {}
		if (Date.now() > deadline) {
			child.kill("SIGKILL");
			throw new Error(`Origin did not start:\n${text}`);
		}
		await new Promise((done) => setTimeout(done, 100));
	}
	return {
		port,
		url: appUrl,
		child,
		output: () => text,
		async stop(signal = "SIGTERM") {
			if (child.exitCode === null) child.kill(signal);
			return exited;
		},
	};
}
