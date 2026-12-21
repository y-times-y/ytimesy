/**
 * Publishes the workspace host agent to the private R2 bucket the edge
 * serves it from (GET /host/v1/bundle, src/server/edge/turn-box-bundle.ts):
 *
 *   node --import tsx scripts/publish-workspace-host.ts --dry-run
 *   CLOUDFLARE_API_TOKEN=... node --import tsx scripts/publish-workspace-host.ts --bucket NAME
 *
 * The bundle is a .tar.gz of infra/workspace-host and
 * infra/claude-runner-box/server.mjs (the agent imports its signing
 * helpers), paths kept, without tests, the benchmark and enroll.mjs (that one
 * runs from the user data, before any download). It goes under
 * workspace-host/<sha256 prefix>.tar.gz; the manifest
 * workspace-host/latest.json is written last, so a host never sees a
 * half-uploaded version. There is no default bucket: name it.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const API = "https://api.cloudflare.com/client/v4";
export const WORKSPACE_HOST_MANIFEST_KEY = "workspace-host/latest.json";
const CONTENTS = [
	"infra/workspace-host",
	"infra/claude-runner-box/server.mjs",
	// The agent's WebSockets (PTY, proxy); pinned by the root lockfile.
	"node_modules/ws",
];
const LEFT_OUT = [
	"*.test.mjs",
	"memory-backend.mjs",
	"bench.mjs",
	"enroll.mjs",
];

export type WorkspaceHostArchive = {
	readonly bytes: Buffer;
	readonly sha256: string;
	readonly key: string;
	readonly manifest: { key: string; sha256: string; version: string };
};

/** The bundle, built with the system tar (GNU tar, bsdtar on macOS and Windows). */
export async function workspaceHostArchive(
	repository: string,
): Promise<WorkspaceHostArchive> {
	const directory = mkdtempSync(join(tmpdir(), "workspace-host-bundle-"));
	try {
		const file = join(directory, "workspace-host.tar.gz");
		execFileSync(
			"tar",
			[
				...LEFT_OUT.flatMap((pattern) => ["--exclude", pattern]),
				// -h: node_modules/ws is a pnpm link; archive the files it points at.
				"-chzf",
				file,
				"-C",
				repository,
				...CONTENTS,
			],
			// No macOS resource-fork entries in the archive.
			{ env: { ...process.env, COPYFILE_DISABLE: "1" } },
		);
		const bytes = readFileSync(file);
		const sha256 = createHash("sha256").update(bytes).digest("hex");
		const key = `workspace-host/${sha256.slice(0, 32)}.tar.gz`;
		return {
			bytes,
			sha256,
			key,
			manifest: { key, sha256, version: sha256.slice(0, 12) },
		};
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

function flag(name: string) {
	const at = process.argv.indexOf(name);
	return at >= 0 ? process.argv[at + 1] : undefined;
}

async function cloudflare(path: string, init: RequestInit = {}) {
	const token = process.env.CLOUDFLARE_API_TOKEN;
	if (!token) throw new Error("CLOUDFLARE_API_TOKEN is not set.");
	const response = await fetch(`${API}${path}`, {
		...init,
		headers: { authorization: `Bearer ${token}`, ...init.headers },
	});
	if (!response.ok)
		throw new Error(`Cloudflare ${path} answered ${response.status}.`);
	return response;
}

async function publish(archive: WorkspaceHostArchive, bucket: string) {
	const accounts = (await (await cloudflare("/accounts")).json()) as {
		result: { id: string }[];
	};
	const account = accounts.result[0]?.id;
	if (!account) throw new Error("No Cloudflare account.");
	const put = (objectKey: string, body: Uint8Array | string, type: string) =>
		cloudflare(
			`/accounts/${account}/r2/buckets/${bucket}/objects/${encodeURIComponent(objectKey)}`,
			{
				method: "PUT",
				headers: { "content-type": type },
				body:
					typeof body === "string" ? body : new Blob([new Uint8Array(body)]),
			},
		);
	await put(archive.key, archive.bytes, "application/gzip");
	await put(
		WORKSPACE_HOST_MANIFEST_KEY,
		JSON.stringify(archive.manifest),
		"application/json",
	);
}

async function main() {
	const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
	const dryRun = process.argv.includes("--dry-run");
	const bucket = flag("--bucket");
	if (!dryRun && !bucket)
		throw new Error("Name the R2 bucket with --bucket (or pass --dry-run).");
	const archive = await workspaceHostArchive(repository);
	if (dryRun) {
		console.log(
			`Dry run: would publish ${archive.key} (${archive.bytes.byteLength} bytes, version ${archive.manifest.version}) and then ${WORKSPACE_HOST_MANIFEST_KEY}: ${JSON.stringify(archive.manifest)}`,
		);
		return;
	}
	await publish(archive, bucket as string);
	console.log(
		`Published ${archive.key} to ${bucket} (version ${archive.manifest.version}).`,
	);
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
	await main();
