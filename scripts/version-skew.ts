/**
 * The version-skew check before a website deploy (docs/releases.md, "Version
 * skew"): the desktop app people have installed (the newest published desktop
 * release) runs the journeys against the NEW web build. A deploy that breaks
 * the released app's contract with the website stops here.
 *
 *   node --import tsx scripts/version-skew.ts tag
 *     prints the released desktop tag (from `gh release list`).
 *   node --import tsx scripts/version-skew.ts journeys <tag>
 *     prints the journeys to run: present at that tag and unchanged since.
 *   node --import tsx scripts/version-skew.ts report <vitest-json>
 *     prints the failed journeys; exits 1 when any failed.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

export type Release = {
	readonly tagName: string;
	readonly isDraft: boolean;
	readonly publishedAt: string;
};

const DESKTOP_TAG = /^desktop-v\d+\.\d+\.\d+(?:-[\w.]+)?$/;

/** The newest published (non-draft) desktop release; betas count, as people run them. */
export function releasedDesktopTag(
	releases: readonly Release[],
): string | null {
	const published = releases
		.filter((release) => !release.isDraft && DESKTOP_TAG.test(release.tagName))
		.sort(
			(a, b) =>
				Date.parse(b.publishedAt || "0") - Date.parse(a.publishedAt || "0"),
		);
	return published[0]?.tagName ?? null;
}

/**
 * The journeys the released app is checked with: the ones that existed at its
 * tag and did not change since, so each says what that app already did. A
 * journey written or changed later may test what the released app never had.
 */
export function skewJourneys(
	all: readonly string[],
	git: {
		readonly atTag: ReadonlySet<string>;
		readonly changedSinceTag: ReadonlySet<string>;
	},
): string[] {
	const chosen = all.filter(
		(file) => git.atTag.has(file) && !git.changedSinceTag.has(file),
	);
	if (!chosen.length)
		throw new Error(
			"No journey is unchanged since the released desktop tag: the skew check would run nothing.",
		);
	return chosen;
}

type VitestJson = {
	readonly testResults: readonly {
		readonly name: string;
		readonly status?: string;
		readonly message?: string;
		readonly assertionResults: readonly {
			readonly fullName: string;
			readonly status: string;
		}[];
	}[];
};

/** Each failed journey as "<file>: <name>" (a file that failed before running: its message). */
export function failedJourneys(report: VitestJson): string[] {
	return report.testResults.flatMap((file) => {
		const name = basename(file.name);
		const failed = file.assertionResults
			.filter((test) => test.status === "failed")
			.map((test) => `${name}: ${test.fullName}`);
		if (failed.length) return failed;
		return file.status === "failed"
			? [`${name}: ${(file.message ?? "failed").split("\n")[0]}`]
			: [];
	});
}

const JOURNEYS = "packages/desktop/e2e/journeys";

function main(argv: readonly string[]) {
	const [command, arg] = argv;
	if (command === "tag") {
		const releases = JSON.parse(
			execFileSync(
				"gh",
				[
					"release",
					"list",
					"--limit",
					"100",
					"--json",
					"tagName,isDraft,publishedAt",
				],
				{ encoding: "utf8" },
			),
		) as Release[];
		const tag = releasedDesktopTag(releases);
		if (!tag) throw new Error("No published desktop release.");
		process.stdout.write(`${tag}\n`);
		return;
	}
	if (command === "journeys" && arg) {
		const all = readdirSync(JOURNEYS)
			.filter((file) => file.endsWith(".e2e.ts"))
			.map((file) => join(JOURNEYS, file));
		const git = (...args: string[]) =>
			execFileSync("git", args, { encoding: "utf8" })
				.split("\n")
				.filter(Boolean);
		const atTag = new Set(git("ls-tree", "-r", "--name-only", arg, JOURNEYS));
		const changedSinceTag = new Set(
			git("diff", "--name-only", arg, "HEAD", "--", JOURNEYS),
		);
		process.stdout.write(
			`${skewJourneys(all, { atTag, changedSinceTag }).join("\n")}\n`,
		);
		return;
	}
	if (command === "report" && arg) {
		const failed = failedJourneys(
			JSON.parse(readFileSync(arg, "utf8")) as VitestJson,
		);
		if (!failed.length) {
			process.stdout.write("Every skew journey passed.\n");
			return;
		}
		process.stdout.write(
			`The released desktop app fails against this web build:\n${failed.map((line) => `- ${line}`).join("\n")}\n`,
		);
		process.exitCode = 1;
		return;
	}
	throw new Error(
		"Usage: version-skew.ts tag | journeys <tag> | report <json>",
	);
}

if (process.argv[1]?.endsWith("version-skew.ts")) main(process.argv.slice(2));
