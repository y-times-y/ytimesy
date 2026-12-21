// QA matrix C: the scratch repositories the copied sessions and the delegation tests point at.
//   node scripts/ademark/qa-c-repos.mjs <dir> name...
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, ...names] = process.argv.slice(2);
const env = {
	...process.env,
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_AUTHOR_NAME: "QA",
	GIT_AUTHOR_EMAIL: "qa@example.com",
	GIT_COMMITTER_NAME: "QA",
	GIT_COMMITTER_EMAIL: "qa@example.com",
};
for (const name of names) {
	const repo = join(dir, name);
	rmSync(repo, { recursive: true, force: true });
	mkdirSync(repo, { recursive: true });
	const run = (...args) => execFileSync("git", args, { cwd: repo, env });
	run("init", "-q", "-b", "main");
	writeFileSync(join(repo, "README.md"), `# ${name}\n`);
	run("add", ".");
	run("commit", "-q", "-m", "first");
}
// A repository project's folder: its origin is the seeded project's repository (y-times-y/ytimesy),
// redirected to a local bare repository so a push has somewhere to go.
if (names.includes("super-app")) {
	const bare = join(dir, "remote.git");
	rmSync(bare, { recursive: true, force: true });
	mkdirSync(bare, { recursive: true });
	execFileSync("git", ["init", "-q", "--bare", "-b", "main"], {
		cwd: bare,
		env,
	});
	const repo = join(dir, "super-app");
	const run = (...args) => execFileSync("git", args, { cwd: repo, env });
	run("remote", "add", "origin", "https://github.com/y-times-y/ytimesy.git");
	run(
		"config",
		`url.${bare}.insteadOf`,
		"https://github.com/y-times-y/ytimesy.git",
	);
	run("push", "-q", "origin", "main");
}
console.log(names.join(" "));
