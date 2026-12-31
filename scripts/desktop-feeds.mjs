// Which update feeds a promoted version goes to (desktop.yml, promote). Plain
// JavaScript like desktop-update-info.mjs: the job has no node_modules.
//
//   node scripts/desktop-feeds.mjs 0.2.0 stable [what the beta feed serves now]
//
// Early access gets every version: its own first ones, and each stable one
// unless it already has something newer (else an app on early access would be
// left behind, or taken back). A pre-release never reaches everyone by itself:
// only when Stable is asked for, which is how a bad release is rolled back.
import { pathToFileURL } from "node:url";

const parts = (version) => {
	const [numbers, ...rest] = version.split("-");
	return {
		numbers: numbers.split(".").map(Number),
		pre: rest.join("-").split(".").filter(Boolean),
	};
};

/** Semver order: negative when `a` is older; 0.2.0-beta.15 is older than 0.2.0. */
export function compareDesktopVersions(a, b) {
	const [x, y] = [parts(a), parts(b)];
	for (let i = 0; i < 3; i++) {
		const by = (x.numbers[i] ?? 0) - (y.numbers[i] ?? 0);
		if (by) return by;
	}
	if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
	for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
		const [p, q] = [x.pre[i], y.pre[i]];
		if (p === q) continue;
		if (p === undefined) return -1;
		if (q === undefined) return 1;
		const [m, n] = [Number(p), Number(q)];
		if (!Number.isNaN(m) && !Number.isNaN(n)) return m - n;
		return p < q ? -1 : 1;
	}
	return 0;
}

/** The feeds to write: ["beta"], ["stable"] or both. */
export function promotedFeeds(version, channel, betaServes) {
	if (channel !== "stable") return ["beta"];
	return betaServes && compareDesktopVersions(betaServes, version) > 0
		? ["stable"]
		: ["stable", "beta"];
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const [version, channel, betaServes] = process.argv.slice(2);
	if (!version || !["stable", "beta"].includes(channel ?? "")) {
		console.error(
			"Usage: desktop-feeds.mjs <version> <stable|beta> [beta serves]",
		);
		process.exit(1);
	}
	console.log(promotedFeeds(version, channel, betaServes || null).join(" "));
}
