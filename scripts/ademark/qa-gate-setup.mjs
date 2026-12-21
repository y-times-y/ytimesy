// QA gate fixture setup (throwaway): git repos and a fixture sessions HOME with rewritten paths.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const W = "/tmp/qa-gate/work";
for (const r of ["repo1", "repo2", "fx-cloud", "fx-cli"]) {
	const d = path.join(W, r);
	fs.mkdirSync(d, { recursive: true });
	const g = (...a) => execFileSync("git", a, { cwd: d, stdio: "ignore" });
	g("init", "-q");
	g("config", "user.email", "qa@example.com");
	g("config", "user.name", "QA");
	fs.writeFileSync(path.join(d, "README.md"), `# ${r}\n`);
	g("add", "-A");
	g("commit", "-q", "-m", "init");
}
const P = path.join(os.homedir(), ".claude", "projects");
const copies = [
	[
		"-Users-hetpatel-Documents-ChatGPT-cloud",
		"bea1c2ab-55e5-417a-ae62-9474121267a8",
		"/Users/hetpatel/Documents/ChatGPT/cloud",
		"-tmp-qa-gate-work-fx-cloud",
		"/tmp/qa-gate/work/fx-cloud",
	],
	[
		"-Users-hetpatel-Documents-ChatGPT-harness-public-packages-ytimesy-cli",
		"a7eb82d3-2b85-4ac9-ac0e-8a37ca6c05e0",
		"/Users/hetpatel/Documents/ChatGPT/harness-public/packages/ytimesy-cli",
		"-tmp-qa-gate-work-fx-cli",
		"/tmp/qa-gate/work/fx-cli",
	],
	[
		"-Users-hetpatel-Documents-ChatGPT-harness-public-packages-ytimesy-cli",
		"c3ffedc6-165e-499b-ab6d-5abad1370fcf",
		"/Users/hetpatel/Documents/ChatGPT/harness-public/packages/ytimesy-cli",
		"-tmp-qa-gate-work-fx-cli",
		"/tmp/qa-gate/work/fx-cli",
	],
];
for (const [srcDir, id, from, dstDir, to] of copies) {
	const dst = path.join(W, "shome", ".claude", "projects", dstDir);
	fs.mkdirSync(dst, { recursive: true });
	const text = fs
		.readFileSync(path.join(P, srcDir, `${id}.jsonl`), "utf8")
		.split(from)
		.join(to);
	fs.writeFileSync(path.join(dst, `${id}.jsonl`), text);
	console.log(
		id,
		`${(text.length / 1e6).toFixed(1)} MB`,
		"leftover refs:",
		text.includes(from),
	);
}
