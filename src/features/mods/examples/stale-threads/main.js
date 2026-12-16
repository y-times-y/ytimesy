const DAY = 24 * 60 * 60 * 1000;
let badged = new Set();

async function refresh() {
	let threads;
	try {
		threads = await ytimesy.threads.list();
	} catch {
		return;
	}
	const now = Date.now();
	const next = new Set();
	for (const thread of threads) {
		if (thread.status !== "idle" || !thread.updatedAt) continue;
		const days = Math.floor((now - thread.updatedAt) / DAY);
		if (days < 2) continue;
		next.add(thread.id);
		await ytimesy.threads.badge(
			"stale",
			thread.id,
			days >= 14
				? "Stale " + Math.floor(days / 7) + "w"
				: "Stale " + days + "d",
			days >= 7 ? "warning" : "neutral",
		);
	}
	for (const id of badged)
		if (!next.has(id)) await ytimesy.threads.badge("stale", id, "");
	badged = next;
}

refresh();
setInterval(refresh, 60 * 1000);
ytimesy.on("turn.finished", refresh);
