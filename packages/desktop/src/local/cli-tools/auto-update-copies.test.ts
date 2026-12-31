/**
 * What an automatic update does to every copy on a computer, with real files
 * and processes and FAKE `claude` and `npm` scripts in a temporary folder.
 * The fakes do what the real ones were read to do: `claude install` (and here,
 * worse, `claude update`) runs `npm uninstall -g @anthropic-ai/claude-code`.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { createAutoUpdate } from "./auto-update.ts";
import { createCliTools } from "./manager.ts";

const OLD = "2.1.321";
const NEW = "2.1.358";
const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		fs.rmSync(dir, { recursive: true, force: true });
});

const script = (file: string, body: string) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
	return file;
};
const says = (version: string) =>
	`[ "$1" = --version ] && echo "${version} (Claude Code)"`;

/** A home with a native copy and an npm copy, both old; `update` is what the native one's update does. */
function computer(update: string) {
	const root = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-copies-")),
	);
	dirs.push(root);
	const versions = path.join(root, "home/.local/share/claude/versions");
	const native = path.join(root, "home/.local/bin/claude");
	const npmRoot = path.join(root, "npm");
	const npmCopy = path.join(npmRoot, "bin/claude");
	const pkg = "lib/node_modules/@anthropic-ai/claude-code";
	const vars = `V=${versions} L=${native} P=${npmRoot}`;
	script(
		path.join(versions, OLD),
		`${vars}\n${says(OLD)}\nif [ "$1" = update ]; then\n${update}\nfi`,
	);
	fs.mkdirSync(path.dirname(native), { recursive: true });
	fs.symlinkSync(path.join(versions, OLD), native);
	script(path.join(npmRoot, pkg, "bin/claude.exe"), says(OLD));
	fs.mkdirSync(path.join(npmRoot, "bin"), { recursive: true });
	fs.symlinkSync(path.join(npmRoot, pkg, "bin/claude.exe"), npmCopy);
	// As npm: the prefix is --prefix, else npm_config_prefix, else its own.
	const npm = script(
		path.join(npmRoot, "bin/npm"),
		`P="\${npm_config_prefix:-${npmRoot}}"
C="$1"; LAST=
while [ $# -gt 0 ]; do [ "$1" = --prefix ] && P="$2"; LAST="$1"; shift; done
D="$P/${pkg}"
case "$C" in
  uninstall) rm -rf "$D" "$P/bin/claude";;
  install)
    rm -rf "$D" "$P/bin/claude"
    [ -e "${root}/npm-breaks" ] && exit 1
    [ -e "${root}/npm-breaks-new" ] && [ "\${LAST##*@}" = ${NEW} ] && exit 1
    mkdir -p "$D/bin"
    printf '#!/bin/sh\\necho "%s (Claude Code)"\\n' "\${LAST##*@}" > "$D/bin/claude.exe"
    chmod +x "$D/bin/claude.exe"; ln -s "$D/bin/claude.exe" "$P/bin/claude";;
esac`,
	);
	const version = (file: string) => {
		try {
			return execFileSync(file, ["--version"], { encoding: "utf8" }).split(
				" ",
			)[0];
		} catch {
			return null;
		}
	};
	/** The app on this computer, its chats running `route`. */
	const app = (route: string) => {
		const manager = createCliTools({
			env: {
				HOME: path.join(root, "home"),
				PATH: `${npmRoot}/bin:/usr/bin:/bin`,
			},
			home: path.join(root, "home"),
			// Not darwin: that would look into /Applications too.
			platform: "linux",
			usualFolders: [path.dirname(native), path.dirname(npmCopy)],
			claudeRouteBinary: () => route,
			latest: {
				known: () => ({ claude: NEW }),
				refresh: async () => ({ versions: { claude: NEW }, registry: "ok" }),
				settled: () => true,
			},
			confirm: async () => {
				throw new Error("nobody is asked");
			},
			push: () => undefined,
			progress: () => undefined,
			pause: async () => undefined,
			autoUpdate: () => auto.view(),
		});
		const auto = createAutoUpdate({
			file: path.join(root, "auto.json"),
			claude: async () => (await manager.status()).tools[0],
			busy: () => false,
			openElsewhere: async () => false,
			turnedOff: () => false,
			update: (guard) => manager.updateClaude(guard, () => undefined),
			updated: () => undefined,
		});
		return { manager, auto };
	};
	return { root, versions, native, npmCopy, npm, version, app };
}

const installsNew = `printf '#!/bin/sh\\necho "${NEW} (Claude Code)"\\n' > "$V/${NEW}"
chmod +x "$V/${NEW}"; ln -sfn "$V/${NEW}" "$L"`;

it("native: updates that copy only, though its update tries to remove the npm one", async () => {
	const pc = computer(
		`${installsNew}\nnpm uninstall -g @anthropic-ai/claude-code`,
	);
	expect(await pc.app(pc.native).auto.check()).toBe("updated");
	expect(pc.version(pc.native)).toBe(NEW);
	expect(pc.version(pc.npmCopy)).toBe(OLD);
	// The fake has teeth: run as a terminal would, it does remove the npm copy.
	execFileSync(path.join(pc.versions, OLD), ["update"], {
		env: { PATH: `${path.dirname(pc.npm)}:/usr/bin:/bin` },
	});
	expect(fs.existsSync(pc.npmCopy)).toBe(false);
});

it("native: a failure that takes the launcher away gets it back, on the old version", async () => {
	const pc = computer(`rm "$L"; exit 1`);
	const { auto } = pc.app(pc.native);
	expect(await auto.check()).toBe("failed");
	expect(pc.version(pc.native)).toBe(OLD);
	expect(pc.version(pc.npmCopy)).toBe(OLD);
	expect(auto.view().repair).toBeUndefined();
	expect(await auto.check()).toBe("tried");
});

it("native: when nothing can be put back it says so with the command, and does not take another copy for it", async () => {
	const pc = computer(`rm -rf "$V" "$L"; exit 1`);
	const { auto } = pc.app(pc.native);
	expect(await auto.check()).toBe("failed");
	expect(auto.view()).toMatchObject({
		on: true,
		repair: expect.stringContaining("claude.ai/install.sh"),
	});
	expect(auto.view().updatedTo).toBeUndefined();
	expect(pc.version(pc.npmCopy)).toBe(OLD);
	// Still said after a restart of the app.
	expect(pc.app(pc.native).auto.view().repair).toBeDefined();
});

it("npm: updates that copy only, in its own folder", async () => {
	const pc = computer(installsNew);
	expect(await pc.app(pc.npmCopy).auto.check()).toBe("updated");
	expect(pc.version(pc.npmCopy)).toBe(NEW);
	expect(pc.version(pc.native)).toBe(OLD);
});

it("npm: a new version that does not install is replaced by the old one", async () => {
	const pc = computer(installsNew);
	fs.writeFileSync(path.join(pc.root, "npm-breaks-new"), "");
	const { auto } = pc.app(pc.npmCopy);
	expect(await auto.check()).toBe("failed");
	expect(pc.version(pc.npmCopy)).toBe(OLD);
	expect(auto.view().repair).toBeUndefined();
});

it("npm: when the old one does not install either, it says so with the command", async () => {
	const pc = computer(installsNew);
	fs.writeFileSync(path.join(pc.root, "npm-breaks"), "");
	const { auto } = pc.app(pc.npmCopy);
	expect(await auto.check()).toBe("failed");
	expect(auto.view().repair).toBe(
		`npm install -g --prefix ${path.join(pc.root, "npm")} @anthropic-ai/claude-code@latest`,
	);
	expect(pc.version(pc.native)).toBe(OLD);
});

it("a crash in the middle of an update is still said at the next start", async () => {
	const pc = computer(installsNew);
	const crashed = createAutoUpdate({
		file: path.join(pc.root, "auto.json"),
		claude: async () => (await pc.app(pc.native).manager.status()).tools[0],
		busy: () => false,
		openElsewhere: async () => false,
		turnedOff: () => false,
		update: async (guard) => {
			await guard("the command");
			throw new Error("the app ended here");
		},
		updated: () => undefined,
	});
	await expect(crashed.check()).rejects.toThrow();
	expect(pc.app(pc.native).auto.view().repair).toBe("the command");
});
