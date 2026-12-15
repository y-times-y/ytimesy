/**
 * A program in the terminal that opens a web page (npm's "Press ENTER to open
 * in the browser", git, gh, `open`-style tools that honour $BROWSER) asks the
 * app instead of the system: the shell's BROWSER is a tiny script that drops
 * the address in a folder the app watches, and the app hands it to the browser
 * like any clicked link (once, and a failure shows with Copy and Open). The
 * old way, each tool spawning the system's opener from inside the pty, gave no
 * sign when it did nothing.
 */
import fs from "node:fs";
import path from "node:path";

/** The script a program runs as `$BROWSER <address>`. Returns its path. */
export function writeBrowserHelper(folder: string): string {
	fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
	const file = path.join(folder, "open-link");
	const script = [
		"#!/bin/sh",
		`dir=${JSON.stringify(path.join(folder, "requests"))}`,
		'mkdir -p "$dir" || exit 1',
		'for url in "$@"; do',
		'  tmp=$(mktemp "$dir/.XXXXXX") || exit 1',
		'  printf %s "$url" > "$tmp" && mv "$tmp" "$tmp.url"',
		"done",
		"",
	].join("\n");
	if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== script)
		fs.writeFileSync(file, script, { mode: 0o755 });
	fs.chmodSync(file, 0o755);
	return file;
}

/** Hands each address the helper drops to `onAddress`; returns the stop function. */
export function watchBrowserRequests(
	folder: string,
	onAddress: (url: string) => void,
): () => void {
	const requests = path.join(folder, "requests");
	fs.mkdirSync(requests, { recursive: true, mode: 0o700 });
	const drain = () => {
		let names: string[];
		try {
			names = fs.readdirSync(requests);
		} catch {
			return;
		}
		for (const name of names) {
			if (!name.endsWith(".url") || !name.startsWith(".")) continue;
			const file = path.join(requests, name);
			let url: string;
			try {
				url = fs.readFileSync(file, "utf8").trim();
				fs.rmSync(file, { force: true });
			} catch {
				continue;
			}
			if (url) onAddress(url);
		}
	};
	drain();
	let watcher: fs.FSWatcher | undefined;
	try {
		watcher = fs.watch(requests, drain);
	} catch {
		// No watcher on this system: the poll below still delivers.
	}
	const poll = setInterval(drain, 1000);
	poll.unref?.();
	return () => {
		watcher?.close();
		clearInterval(poll);
	};
}
