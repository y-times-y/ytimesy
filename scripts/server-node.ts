import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * The Node our servers run, which is not the Node CI runs (24). On 2026-12-31
 * a dependency that needs Node 22.19 passed every check and crashed the first
 * web server on 22.11 (it went back by itself). What a server loads is checked
 * on the server's own Node: SERVER_NODE names that binary.
 */
const SERVER_BOOTSTRAPS = [
	"infra/origin/user-data.sh",
	"infra/turn-box/bootstrap.sh",
	"infra/claude-runner-box/bootstrap.sh",
] as const;

/** The one version every server's bootstrap script installs. */
export function serverNodeVersion(root: string): string {
	const versions = new Map(
		SERVER_BOOTSTRAPS.map((file) => {
			const found = /^NODE_VERSION=(\d+\.\d+\.\d+)$/m.exec(
				readFileSync(join(root, file), "utf8"),
			)?.[1];
			if (!found) throw new Error(`${file} names no NODE_VERSION.`);
			return [file, found] as const;
		}),
	);
	const [version, ...others] = new Set(versions.values());
	if (!version || others.length)
		throw new Error(
			`The servers do not share one Node: ${[...versions].map((entry) => entry.join(" ")).join(", ")}.`,
		);
	return version;
}

/** The path of that Node. Throws, saying what to do, when it is another version. */
export function serverNode(
	root: string,
	binary: string = process.env.SERVER_NODE || process.execPath,
	versionOf: (binary: string) => string = (path) =>
		execFileSync(path, ["--version"], { encoding: "utf8" }).trim(),
): string {
	const wanted = `v${serverNodeVersion(root)}`;
	const found = versionOf(binary);
	if (found !== wanted)
		throw new Error(
			`The servers run Node ${wanted}, but this check would run ${found}. Set SERVER_NODE to a Node ${wanted} binary (https://nodejs.org/dist/${wanted}/).`,
		);
	return resolve(binary);
}
