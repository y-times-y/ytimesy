// electron-builder's afterPack hook: runs after the app is laid out and before
// it is signed. npm's node-pty package has its macOS `spawn-helper` without
// the executable bit, and without it every terminal fails to start
// (posix_spawnp failed). Set it on every copy in the packed app.
const fs = require("node:fs");
const path = require("node:path");

function helpers(folder, found = []) {
	let entries;
	try {
		entries = fs.readdirSync(folder, { withFileTypes: true });
	} catch {
		return found;
	}
	for (const entry of entries) {
		const full = path.join(folder, entry.name);
		if (entry.isDirectory()) helpers(full, found);
		else if (entry.name === "spawn-helper" && full.includes("node-pty"))
			found.push(full);
	}
	return found;
}

exports.default = async function afterPack(context) {
	for (const helper of helpers(context.appOutDir)) fs.chmodSync(helper, 0o755);
};
exports.helpers = helpers;
