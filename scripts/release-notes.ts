/**
 * Release notes for a production deploy or a version tag, from the commits
 * between two refs (docs/versioning.md):
 *
 *   node --import tsx scripts/release-notes.ts <from> <to> [--repo owner/name] [--build id] [--title text]
 *
 *   node --import tsx scripts/release-notes.ts --next-version --build id --out notes.md
 *
 * The second form is the product's next version (v0.0.N) after a deploy: it
 * writes the notes since the last version and prints `<tag><TAB><title>`, or
 * nothing when no commit is new.
 *
 * Prints Markdown: merged pull requests newest first, then a count of commits
 * that came in without a pull request. Read-only; it never tags or publishes.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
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

/** The highest `vX.Y.Z` tag and the patch after it; null when there is none. */
export function nextVersion(
	tags: readonly string[],
): { previous: string; next: string } | null {
	const versions = tags
		.map((tag) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag))
		.filter((match) => match !== null)
		.map((match) => [Number(match[1]), Number(match[2]), Number(match[3])])
		.sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);
	const last = versions[0];
	if (!last) return null;
	return {
		previous: `v${last.join(".")}`,
		next: `v${last[0]}.${last[1]}.${last[2] + 1}`,
	};
}

const TITLE_LIMIT = 120;

/** `v0.0.28: <the newest pull request>, and 3 more`. */
export function versionTitle(
	version: string,
	/** Newest first. */
	commits: readonly NoteCommit[],
): string {
	const parsed = commits.map((commit) => parseSubject(commit.subject));
	const lead = parsed.find((commit) => commit.pr !== null) ?? parsed[0];
	const more = commits.length > 1 ? `, and ${commits.length - 1} more` : "";
	const room = TITLE_LIMIT - version.length - 2 - more.length;
	const text = (lead?.text ?? "").trim();
	const short =
		text.length > room
			? `${text.slice(0, room - 3).replace(/\s+\S*$/, "")}...`
			: text;
	return `${version}: ${short}${more}`;
}

/** A merge commit's subject names only a branch; its body starts with the pull request's title. */
export function commitSubject(subject: string, body: string): string {
	const merge = /^Merge pull request #(\d+) /.exec(subject);
	if (!merge) return subject;
	return `${body.trim().split("\n")[0] || subject} (#${merge[1]})`;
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
		["log", "--first-parent", "--format=%h%x1f%s%x1f%b%x1e", `${from}..${to}`],
		{ encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
	).trim();
	if (!out) return [];
	return out
		.split("\x1e")
		.filter((entry) => entry.trim())
		.map((entry) => {
			const [sha = "", subject = "", body = ""] = entry.trim().split("\x1f");
			return { sha, subject: commitSubject(subject, body) };
		});
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const args = process.argv.slice(2);
	const flag = (name: string, fallback: string) => {
		const at = args.indexOf(name);
		return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
	};
	if (args.includes("--next-version")) {
		const version = nextVersion(
			execFileSync("git", ["tag", "--list", "v*"], { encoding: "utf8" })
				.trim()
				.split("\n"),
		);
		if (!version) throw new Error("There is no v* tag to count from.");
		const commits = commitsBetween(version.previous, "HEAD");
		if (commits.length) {
			const title = versionTitle(version.next, commits);
			writeFileSync(
				flag("--out", "notes.md"),
				`${releaseNotes({ title, build: flag("--build", "HEAD"), repo: flag("--repo", "y-times-y/ytimesy"), commits })}\n`,
			);
			console.log(`${version.next}\t${title}`);
		}
		process.exit(0);
	}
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
