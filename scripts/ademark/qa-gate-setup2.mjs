// QA gate fixture 2 (throwaway): one imported session whose folder is spelled canonically (/private/tmp),
// under a fresh session id, to tell a symlink-spelling artifact from a real folder bug.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const from =
	"/Users/hetpatel/Documents/ChatGPT/harness-public/packages/ytimesy-cli";
const to = "/private/tmp/qa-gate/work/fx-cli";
const oldId = "c3ffedc6-165e-499b-ab6d-5abad1370fcf";
const newId = "c3ffedc6-0000-4000-8000-00000000cafe";
const src = path.join(
	os.homedir(),
	".claude",
	"projects",
	"-Users-hetpatel-Documents-ChatGPT-harness-public-packages-ytimesy-cli",
	`${oldId}.jsonl`,
);
const dst = path.join(
	"/tmp/qa-gate/work/shome2/.claude/projects/-private-tmp-qa-gate-work-fx-cli",
);
fs.mkdirSync(dst, { recursive: true });
const text = fs
	.readFileSync(src, "utf8")
	.split(from)
	.join(to)
	.split(oldId)
	.join(newId);
fs.writeFileSync(path.join(dst, `${newId}.jsonl`), text);
console.log("written", (text.length / 1e6).toFixed(1), "MB");
