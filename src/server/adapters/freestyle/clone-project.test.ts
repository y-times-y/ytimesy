import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
	preparedCheckoutFromReuse,
	preparedCheckoutPathFromReuse,
	reuseHostClonedCheckoutCommand,
	reusePreparedCheckoutCommand,
} from "./clone-project";

it("finds a prepared checkout without network access or credentials", () => {
	const script = reusePreparedCheckoutCommand("ytimesy");
	// -e: a linked worktree's .git is a file.
	expect(script).toContain('if [ -e "$DEST/.git" ]; then');
	expect(script).not.toContain("git clone");
	expect(preparedCheckoutPathFromReuse("present\n/home/ubuntu/ytimesy\n")).toBe(
		"/home/ubuntu/ytimesy",
	);
	expect(preparedCheckoutPathFromReuse("absent")).toBeNull();
});

it("reads the checkout's branch and path note in the same command", () => {
	const home = mkdtempSync(join(tmpdir(), "reuse-"));
	try {
		execFileSync("git", [
			"init",
			"-q",
			"-b",
			"ytimesy/chat-1",
			join(home, "app"),
		]);
		const stdout = execFileSync(
			"sh",
			["-c", reusePreparedCheckoutCommand("app")],
			{
				env: { PATH: process.env.PATH, HOME: home },
				encoding: "utf8",
			},
		);
		const found = preparedCheckoutFromReuse(stdout);
		expect(found).toMatchObject({
			path: join(home, "app"),
			branch: "ytimesy/chat-1",
		});
		expect(typeof found?.cwdNote).toBe("string");
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
	expect(
		preparedCheckoutFromReuse(
			"present\n/home/u/app\nbranch:\ncwd:/home/u/app\n",
		),
	).toEqual({ path: "/home/u/app", branch: "", cwdNote: "/home/u/app" });
	expect(preparedCheckoutFromReuse("present\n/home/u/app\n")).toEqual({
		path: "/home/u/app",
		branch: undefined,
		cwdNote: undefined,
	});
});

it("keeps the Freestyle reuse command exactly as it was", () => {
	expect(reusePreparedCheckoutCommand("app")).toMatchSnapshot();
	expect(
		reusePreparedCheckoutCommand("app", {
			name: "Octo Cat",
			email: "1+octocat@users.noreply.github.com",
		}),
	).toMatchSnapshot();
});

it("finds the checkout a workspace host made, in its fixed directory and never under $HOME", () => {
	const root = mkdtempSync(join(tmpdir(), "host-checkout-"));
	const home = join(root, "home");
	const workspace = join(root, "workspace");
	try {
		execFileSync("git", ["init", "-q", "-b", "main", workspace]);
		const script = reuseHostClonedCheckoutCommand(workspace);
		expect(script).not.toContain("$HOME");
		const stdout = execFileSync("sh", ["-c", script], {
			env: { PATH: process.env.PATH, HOME: home },
			encoding: "utf8",
		});
		expect(preparedCheckoutFromReuse(stdout)).toMatchObject({
			path: workspace,
			branch: "main",
		});
		// The managed identity and hooks are set where the agent works.
		const config = (key: string) =>
			execFileSync("git", ["-C", workspace, "config", "--local", key], {
				encoding: "utf8",
			}).trim();
		expect(config("user.name")).toBe("ytimesy-agent[bot]");
		expect(config("core.hooksPath")).toBe(
			join(workspace, ".git", "ytimesy-hooks"),
		);
		// No checkout there: nothing is reported, so nothing is reused.
		const missing = execFileSync(
			"sh",
			["-c", reuseHostClonedCheckoutCommand(join(root, "absent"))],
			{ env: { PATH: process.env.PATH, HOME: home }, encoding: "utf8" },
		);
		expect(preparedCheckoutFromReuse(missing)).toBeNull();
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
