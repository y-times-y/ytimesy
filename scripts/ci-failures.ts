/**
 * What failed in a CI run, without reading raw logs.
 *   pnpm ci:failures <run-id | pr-number | branch>
 * Prints each failing test (file, name, shard job, assertion), grouped by
 * identical error, and the run's failure artifacts. Known load-time noise
 * (React #418, set aside) is left out.
 */
import { execFileSync } from "node:child_process";

const REPO = "y-times-y/ytimesy";
const arg = process.argv[2];
if (!arg) {
	console.error("usage: pnpm ci:failures <run-id | pr-number | branch>");
	process.exit(2);
}
const gh = (...a: string[]) =>
	execFileSync("gh", a, { encoding: "utf8", maxBuffer: 256 << 20 });
const json = <T>(...a: string[]): T => JSON.parse(gh(...a));

let runIds: string[];
if (/^\d{9,}$/.test(arg)) runIds = [arg];
else {
	const branch = /^\d+$/.test(arg)
		? json<{ headRefName: string }>(
				"pr",
				"view",
				arg,
				"--repo",
				REPO,
				"--json",
				"headRefName",
			).headRefName
		: arg;
	runIds = json<{ databaseId: number; conclusion: string; headSha: string }[]>(
		"run",
		"list",
		"--repo",
		REPO,
		"--branch",
		branch,
		"--limit",
		"6",
		"--json",
		"databaseId,conclusion,headSha",
	)
		.filter((r) => r.conclusion === "failure")
		.map((r) => String(r.databaseId));
	if (!runIds.length) console.log("No failed runs for", branch);
}

const NOISE = /Minified React error #418/;
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const strip = (s: string) => s.replace(ANSI, "").replace(/^\S+Z /, "");

for (const id of runIds) {
	const run = json<{
		name: string;
		displayTitle: string;
		url: string;
		jobs: { name: string; conclusion: string; url: string }[];
	}>("run", "view", id, "--repo", REPO, "--json", "name,displayTitle,url,jobs");
	const failed = run.jobs.filter((j) => j.conclusion === "failure");
	console.log(`\n== ${run.name} ${id}: ${run.displayTitle}\n${run.url}`);
	const groups = new Map<string, { tests: Set<string>; jobs: Set<string> }>();
	let log = "";
	try {
		log = gh("run", "view", id, "--repo", REPO, "--log-failed");
	} catch {
		/* no log yet */
	}
	// "<job>\t<step>\t<line>": a FAIL line names the test, the next error lines its assertion.
	const lines = log.split("\n").map((l) => {
		const [job, , ...rest] = l.split("\t");
		return { job, text: strip(rest.join("\t")) };
	});
	for (let i = 0; i < lines.length; i++) {
		const m = lines[i].text.match(/FAIL\s+(\S+)\s+>\s+(.*)$/);
		if (!m) continue;
		let err = "";
		for (let k = i + 1; k < Math.min(i + 8, lines.length); k++) {
			const t = lines[k].text.trim();
			if (/(Error|expected|Timeout|not to be)/.test(t) && !NOISE.test(t)) {
				err = t;
				break;
			}
		}
		const key = err || "(no assertion line found; open the job log)";
		const g = groups.get(key) ?? { tests: new Set(), jobs: new Set() };
		g.tests.add(
			`${m[1].replace(/^packages\/desktop\/e2e\/journeys\//, "")} > ${m[2]}`,
		);
		g.jobs.add(lines[i].job);
		groups.set(key, g);
	}
	for (const [err, g] of groups) {
		console.log(`\n${err}\n  jobs: ${[...g.jobs].join(", ")}`);
		for (const t of g.tests) console.log(`  - ${t}`);
	}
	if (!groups.size)
		for (const j of failed) console.log(`failed job: ${j.name} ${j.url}`);
	const arts = json<{ artifacts: { name: string }[] }>(
		"api",
		`repos/${REPO}/actions/runs/${id}/artifacts`,
	).artifacts.filter((a) => /failures/.test(a.name));
	if (arts.length)
		console.log(
			`\nartifacts (gh run download ${id} --repo ${REPO} -n <name>): ${arts.map((a) => a.name).join(", ")}`,
		);
}
