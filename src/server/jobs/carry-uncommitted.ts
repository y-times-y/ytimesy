import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * A chat continued from a coding agent's session works in its own worktree,
 * made from the folder's HEAD. The session's folder may hold work that was
 * never committed: this copies it into the new worktree and nothing else. The
 * original folder is only read (`git diff HEAD`, `git ls-files`, file reads);
 * it is never modified or cleaned.
 */
const MAX_PATCH_BYTES = 8 * 1024 * 1024;
const MAX_UNTRACKED_FILES = 200;
const MAX_UNTRACKED_BYTES = 8 * 1024 * 1024;

function run(cwd: string, args: string[], input?: Buffer) {
	return new Promise<Buffer>((resolve, reject) => {
		const child = execFile(
			"git",
			args,
			{
				cwd,
				encoding: "buffer",
				maxBuffer: MAX_PATCH_BYTES + 1024,
				timeout: 30_000,
			},
			(error, stdout) => (error ? reject(error) : resolve(stdout)),
		);
		if (input) child.stdin?.end(input);
	});
}

export type CarryResult = {
	readonly changed: number;
	readonly untracked: number;
	readonly skipped: number;
};

export async function carryUncommittedChanges(
	source: string,
	worktree: string,
): Promise<CarryResult> {
	let changed = 0;
	let untracked = 0;
	let skipped = 0;
	try {
		const names = (await run(source, ["diff", "HEAD", "--name-only", "-z"]))
			.toString("utf8")
			.split("\0")
			.filter(Boolean);
		if (names.length) {
			const patch = await run(source, ["diff", "HEAD", "--binary"]);
			if (patch.length > MAX_PATCH_BYTES) skipped += names.length;
			else {
				await run(worktree, ["apply", "--whitespace=nowarn", "-"], patch);
				changed = names.length;
			}
		}
	} catch {
		skipped += 1;
	}
	try {
		const files = (
			await run(source, ["ls-files", "--others", "--exclude-standard", "-z"])
		)
			.toString("utf8")
			.split("\0")
			.filter(Boolean);
		let bytes = 0;
		for (const file of files) {
			const from = path.join(source, file);
			const to = path.join(worktree, file);
			// Stay inside both folders; take plain files only.
			if (
				!from.startsWith(`${source}${path.sep}`) ||
				!to.startsWith(`${worktree}${path.sep}`)
			)
				continue;
			const stat = fs.lstatSync(from);
			if (
				!stat.isFile() ||
				untracked >= MAX_UNTRACKED_FILES ||
				bytes + stat.size > MAX_UNTRACKED_BYTES
			) {
				skipped++;
				continue;
			}
			fs.mkdirSync(path.dirname(to), { recursive: true });
			fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
			bytes += stat.size;
			untracked++;
		}
	} catch {
		skipped += 1;
	}
	return { changed, untracked, skipped };
}

/** The one line the chat shows; null when nothing was carried. */
export function carryNotice(result: CarryResult): string | null {
	const total = result.changed + result.untracked;
	if (total === 0) return null;
	return `Carried ${total} uncommitted ${total === 1 ? "change" : "changes"} from the session's folder into this chat's copy. The original folder was not touched.`;
}
