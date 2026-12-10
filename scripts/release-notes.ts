/**
 * Release notes for a production deploy or a version tag, from the commits
 * between two refs (docs/versioning.md):
 *
 *   node --import tsx scripts/release-notes.ts <from> <to> [--repo owner/name] [--build id] [--title text]
 *
 * Prints Markdown: merged pull requests newest first, then a count of commits
 * that came in without a pull request. Read-only; it never tags or publishes.
 */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export type NoteCommit = { readonly sha: string; readonly subject: string };

/** A commit subject without its trailing pull request number. */
export function parseSubject(subject: string): {
	text: string;
	pr: number | null;
} {
	const match = /^(.*?)\s*\(#(\d+)\)$/.exec(subject.trim());
	return match
		? { text: match[1], pr: Number(match[2]) }
		: { text: subject.trim(), pr: null };
}

/** `deploy-YYYY-MM-DD-<build>`: one tag per production deploy, apart from product versions. */
export function deployTag(date: Date, build: string): string {
	return `deploy-${date.toISOString().slice(0, 10)}-${build}`;
}

export function releaseNotes(input: {
	readonly title: string;
	readonly build: string;
	readonly repo: string;
	/** Newest first, as `git log` prints them. */
	readonly commits: readonly NoteCommit[];
}): string {
	const lines = [`${input.title}`, "", `Build ${input.build}.`, ""];
	if (!input.commits.length) return [...lines, "No changes."].join("\n");
	const parsed = input.commits.map((commit) => ({
		...commit,
		...parseSubject(commit.subject),
	}));
	const pulls = parsed.filter((commit) => commit.pr !== null);
	const direct = parsed.length - pulls.length;
	for (const commit of pulls)
		lines.push(
			`- ${commit.text} ([#${commit.pr}](https://github.com/${input.repo}/pull/${commit.pr}))`,
		);
	if (direct)
		lines.push(
			"",
			`${direct} commit${direct === 1 ? "" : "s"} without a pull request.`,
		);
	return lines.join("\n");
}

function commitsBetween(from: string, to: string): NoteCommit[] {
	const out = execFileSync(
		"git",
		["log", "--first-parent", "--format=%h%x09%s", `${from}..${to}`],
		{ encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
	).trim();
	if (!out) return [];
	return out.split("\n").map((line) => {
		const [sha, ...rest] = line.split("\t");
		return { sha, subject: rest.join("\t") };
	});
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const args = process.argv.slice(2);
	const flag = (name: string, fallback: string) => {
		const at = args.indexOf(name);
		return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
	};
	const positional = args.filter(
		(arg, at) => !arg.startsWith("--") && !args[at - 1]?.startsWith("--"),
	);
	const [from, to] = positional;
	if (!from || !to) {
		console.error(
			"usage: release-notes.ts <from> <to> [--repo o/n] [--build id] [--title text]",
		);
		process.exit(2);
	}
	console.log(
		releaseNotes({
			title: flag("--title", "Production deploy"),
			build: flag("--build", to),
			repo: flag("--repo", "y-times-y/ytimesy"),
			commits: commitsBetween(from, to),
		}),
	);
}
