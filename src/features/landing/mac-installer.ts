import { latestMacDmg, type MacCpu } from "#/domain/desktop-latest";
import { DESKTOP_VERSION } from "./desktop-download";

const latest = latestMacDmg({
	fetch: (url) => fetch(url, { redirect: "follow" }),
	now: Date.now,
	fallback: DESKTOP_VERSION,
});

/** The redirect both /download/mac addresses answer with. */
export async function macInstallerRedirect(cpu: MacCpu) {
	return new Response(null, {
		status: 302,
		headers: { location: await latest(cpu), "cache-control": "no-store" },
	});
}
