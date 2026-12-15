import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// The owner's report: in a chat on This computer the helpers list was
// misaligned: a working helper's time sat left of the others' (an empty gap
// was kept for its Stop button, which shows only on hover). Every row's time
// ends at the same right edge, and a row keeps no empty gap for a Stop it is
// not showing; the web view of the same chat is checked the same way.

const SLOW = "PANEL-SLOW-BRIEF";
const QUICK = "PANEL-QUICK-BRIEF";

/** The expanded helpers list, measured: each row's right edge, its time's, and its item's. */
const MEASURE = `(() => {
	const panel = document.querySelector('.agent-panel');
	if (!panel) return null;
	if (panel.getAttribute('data-expanded') !== 'true') panel.querySelector('.agent-panel-summary')?.click();
	return [...panel.querySelectorAll('.agent-panel-list > li')]
		.map((li) => {
			const row = li.querySelector('.agent-row');
			if (!row) return null;
			const metric = row.querySelector('.agent-row-metric');
			const stop = li.querySelector('.agent-row-stop');
			const box = (e) => { const r = e.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right) }; };
			return {
				name: row.querySelector('.agent-row-name')?.textContent ?? '',
				status: row.getAttribute('data-status'),
				item: box(li),
				row: box(row),
				metric: metric ? box(metric) : null,
				stop: stop ? { ...box(stop), shown: getComputedStyle(stop).opacity !== '0' } : null,
			};
		})
		.filter(Boolean);
})()`;

type Row = {
	name: string;
	status: string | null;
	item: { left: number; right: number };
	row: { left: number; right: number };
	metric: { left: number; right: number } | null;
	stop: { left: number; right: number; shown: boolean } | null;
};

function misaligned(where: string, rows: Row[]) {
	const wrong: string[] = [];
	const ends = rows
		.filter((row) => row.metric)
		.map((row) => ({ name: row.name, right: row.metric?.right ?? 0 }));
	if (ends.length < 3)
		wrong.push(
			`${where}: ${ends.length} rows show a time (${JSON.stringify(rows)})`,
		);
	const rightmost = Math.max(...ends.map((end) => end.right));
	for (const end of ends)
		if (Math.abs(end.right - rightmost) > 1)
			wrong.push(
				`${where}: ${end.name}'s time ends at ${end.right}, others at ${rightmost}`,
			);
	for (const row of rows)
		if (row.item.right - row.row.right > 1 && !row.stop?.shown)
			wrong.push(
				`${where}: ${row.name} keeps an empty ${row.item.right - row.row.right}px gap for a Stop it does not show`,
			);
	if (!rows.some((row) => row.stop))
		wrong.push(`${where}: no working helper offers Stop`);
	return wrong;
}

test("the helpers list of a chat on this computer keeps every time in one right-aligned column, with no empty gap for a hidden Stop", () =>
	journey(
		context,
		"helpers-panel-aligned",
		async (app) => {
			await app.addProjectFromFolder();
			const ask = "Start a slow and a quick helper";
			const release = app.model.hold(SLOW);
			try {
				app.model.script = (request) => {
					if (
						request.lastUser.includes(QUICK) &&
						!request.lastUser.includes(ask)
					)
						return { text: "Quick helper done" };
					if (!request.lastUser.includes(ask)) return undefined;
					if (request.toolsSince === 0)
						return {
							tool: {
								name: "agent",
								input: {
									role: "researcher",
									title: "Slow look",
									brief: `${SLOW}: look slowly.`,
								},
							},
						};
					if (request.toolsSince === 1)
						return {
							tool: {
								name: "agent",
								input: {
									role: "researcher",
									title: "Quick look",
									brief: `${QUICK}: look quickly.`,
								},
							},
						};
					return undefined;
				};
				const { chatId } = await app.startChat(ask);
				await app.waitForReply(chatId, ask, 90_000);

				const wrong: string[] = [];
				// The quick helper is done, the slow one works: both listed with Main.
				let rows: Row[] = [];
				const end = Date.now() + 60_000;
				while (Date.now() < end) {
					rows = ((await app.c.eval<Row[] | null>(MEASURE, false)) ??
						[]) as Row[];
					if (
						rows.length >= 3 &&
						rows.some((row) => row.status === "working" && row.stop) &&
						rows.some((row) => row.status === "done") &&
						rows.filter((row) => row.metric).length >= 3
					)
						break;
					await delay(500);
				}
				await delay(800);
				rows = ((await app.c.eval<Row[] | null>(MEASURE, false)) ??
					[]) as Row[];
				await app.shot(
					"helpers-panel-app",
					process.env.E2E_PANEL_SHOTS ?? process.env.E2E_ARTIFACTS,
				);
				console.log(`[e2e] app rows: ${JSON.stringify(rows)}`);
				wrong.push(...misaligned("app", rows));

				const web = await WebPage.open(context);
				try {
					await web.openThread(chatId);
					await web.shows(`Echo: ${ask}`);
					let webRows: Row[] = [];
					const webEnd = Date.now() + 30_000;
					while (Date.now() < webEnd) {
						webRows = ((await web.page.evaluate(MEASURE)) ?? []) as Row[];
						if (webRows.filter((row) => row.metric).length >= 3) break;
						await delay(500);
					}
					await delay(800);
					webRows = ((await web.page.evaluate(MEASURE)) ?? []) as Row[];
					await web.shot(
						"helpers-panel-web",
						process.env.E2E_PANEL_SHOTS ?? process.env.E2E_ARTIFACTS,
					);
					console.log(`[e2e] web rows: ${JSON.stringify(webRows)}`);
					// The web may not offer Stop for a helper on another device, and
					// shows a computer chat's helpers only once it can read them there
					// (the live helpers read): what it shows is aligned the same way.
					if (webRows.length)
						wrong.push(
							...misaligned("web", webRows).filter(
								(line) =>
									!line.endsWith("no working helper offers Stop") &&
									!/: \d+ rows show a time/.test(line),
							),
						);
				} finally {
					await web.close();
				}
				const { toasts, pageErrors } = await app.problems();
				if (toasts.length) wrong.push(`toasts: ${toasts.join(" | ")}`);
				if (pageErrors.length)
					wrong.push(`page errors: ${pageErrors.join(" | ")}`);
				expect(wrong).toEqual([]);
			} finally {
				release();
			}
		},
		{ repos: ["panel-app"] },
	));
