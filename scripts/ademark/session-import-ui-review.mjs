// Builds the review page of the coding-session import UI from the screenshots.
//   node scripts/ademark/session-import-ui-review.mjs <shots dir> <review dir>
// Copies the PNGs next to index.html (sibling files) and writes the page.
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const [shotsArg, reviewArg] = process.argv.slice(2);
if (!shotsArg || !reviewArg) throw new Error("usage: <shots dir> <review dir>");
const shots = resolve(shotsArg);
const review = resolve(reviewArg);
mkdirSync(join(review, "shots"), { recursive: true });
for (const file of readdirSync(shots))
	if (file.endsWith(".png"))
		copyFileSync(join(shots, file), join(review, "shots", file));
const has = (name) => existsSync(join(review, "shots", name));

const SECTIONS = [
	{
		id: "modal",
		title: "Sessions detected (the redesign)",
		lead: "The import card as a modal window (setup) and as a panel with the same body (Settings > Import). Hidden real Electron, fixture HOME with 100 Claude Code, 28 Codex and a few of the other agents, own profile and database. Dark first, then light (the primary button inverts: dark button, light label). 1440 wide and a 420 wide narrow window.",
		shots: [
			[
				"modal-01-found-dark",
				"Setup, dark: one row per detected agent with its mark at one size, name left, count right, a total row, Import as a white button, a quiet Skip and a small 'Choose sessions' link. Focus starts on Import.",
				"",
			],
			[
				"modal-01-found-light",
				"The same in light: the primary inverts to a dark button with a light label.",
				"",
			],
			[
				"modal-02-importing-dark",
				"Importing: a thin progress bar, 'Importing N of 134' and Cancel (Esc does nothing while it runs).",
				"",
			],
			["modal-02-importing-light", "Importing, light.", ""],
			[
				"modal-03-settings-dark",
				"Settings > Import after a run: the same body as a panel, 'Imported 134 sessions' and Choose sessions.",
				"The Settings window itself is dark-only in the app; the light shot only shows the panel's tokens.",
			],
			["modal-03-settings-light", "Settings panel with light tokens.", ""],
		],
	},
	{
		id: "no-blue",
		title: "One primary action, no blue",
		lead: "Every primary action in the import flow is the same white-on-dark button (dark with a light label in light): the modal's Import, Import new (n), the Settings panel and the Choose sessions dialog's actions. A script walked every visible button and link on each surface in dark and light and found no blue-dominant background, text, border or outline (empty list on the modal, the Choose sessions dialog, Settings and the home screen after the run).",
		shots: [
			[
				"modal-01b-choose-dialog-dark",
				"The Choose sessions dialog opened from the modal (the modal steps aside).",
				"",
			],
			[
				"modal-03-settings-dark",
				"Settings > Import: the same primary and body.",
				"",
			],
		],
	},
	{
		id: "sidebar",
		title: "Imported chats in the sidebar",
		lead: "Imported chats are the sidebar's own thread rows (the Y mark, title, a meta line with the folder and a small download icon whose tooltip says 'Imported from <agent>', the session's own age), hanging under a folder row that looks like a project row (folder icon, name, count, chevron). A folder with more than five starts collapsed. Same hover and selected states as the Threads list. They are not in the Threads list or the Super agent's count. The bespoke imported-sessions styling is gone.",
		shots: [
			[
				"modal-04-sidebar-collapsed",
				"After the import: folder rows, folders with more than five collapsed.",
				"",
			],
			[
				"modal-05-sidebar-expanded",
				"One folder opened: thread rows under their folder row.",
				"",
			],
			[
				"modal-06-sidebar-hover",
				"Hover on a thread row (the shared hover state).",
				"",
			],
			[
				"modal-07-sidebar-selected",
				"An imported chat open and its row selected.",
				"",
			],
		],
	},
	{
		id: "history",
		title: "A long imported chat: all of its history",
		lead: "Fixture: one Claude Code session of 2,500 turns (a user message, a reply and a tool call each: 5,000 messages, 10,000 events) and one of 300 turns, imported in the hidden real Electron app. Before the fix the import kept only the newest 6,000 events, so the 2,500-turn session lost its first 1,000 turns (the first message that opened was HISTORY-USER-1001, with a note that earlier history was left out). The cap is now 40,000 events, a safety bound only. After: all 7,502 items are in the store and read back page by page, the chat opens scrolled to the end, scrolling up loads older items on demand and reaches the very first message. The same cap applies to the Continue a session import from the composer (shared code); the web chat page has no such cap.",
		shots: [
			[
				"long2500-02-opened-at-end",
				"The 2,500-turn chat opens at its end (the newest message).",
				"",
			],
			[
				"long2500-03-scrolled-to-top",
				"Scrolled all the way up: the very first message, HISTORY-USER-1, under the 'Imported from Claude Code. 5000 messages.' line.",
				"The chat's title bar shows the last message's text (the session title), as before.",
			],
			[
				"long300-01-sidebar-bottom",
				"The sidebar with every imported folder open (116 rows): the list scrolls, and its last row ends right above the account button.",
				"",
			],
		],
	},
	{
		id: "today",
		title: "Today",
		lead: "What the desktop app has now: the importer lives only in the composer's folder menu. Onboarding has no step for it and Settings > Import is the copy-prompt card for the web.",
		shots: [
			[
				"today-04-composer",
				"New chat on This computer, with the setup card (GitHub not connected here). Nothing says sessions can be brought in.",
				"The 'Bring your agent sessions' step exists in code but is never shown; the card only asks for GitHub or a model.",
			],
			[
				"today-05-folder-menu",
				"The one entry: 'Continue a session…' at the end of the folder menu.",
				"Easy to miss; it sits between folders and 'Add project folder…'.",
			],
			[
				"today-06-dialog",
				"The dialog: sessions grouped by folder, newest first, with a search box.",
				"No per-agent counts and no way to see only one agent.",
			],
			[
				"today-07-continuing-preview",
				"A session chosen: the Continuing chip and the thread above the composer, before the first send.",
				"",
			],
			[
				"today-01-home",
				"The home screen today (the project's Super agent).",
				"No entry for sessions anywhere on this screen.",
			],
			[
				"today-08-settings-import",
				"Settings > Import today: the copy-prompt card and a 'Choose a session on this computer' button that pushes work to a cloud chat.",
				"A different flow from the composer's local one, and the 7 agent marks are inert.",
			],
		],
	},
	{
		id: "bulk",
		title: "Import all (new)",
		lead: "The owner's spec: one card, Import copies every detected session (the newest 300) into the local store as ordinary chats, in the background. Fixture: 100 Claude Code and 28 Codex sessions in 7 folders.",
		shots: [
			[
				"bulk-01-card",
				"The card in the setup step: total, split by count, Import in the accent blue, quiet Skip, small 'Choose sessions' link.",
				"Nothing off; the link sits tight against Skip.",
			],
			[
				"bulk-02-importing",
				"While it runs: one quiet line 'Importing 18 of 128', a thin bar and Cancel. The composer stays usable.",
				"The card is the only indicator here; the sidebar shows a small line too.",
			],
			[
				"bulk-04-sidebar",
				"Imported chats in their own sidebar section after the real threads, under their folder's name; folders with more than five start collapsed and show their count.",
				"The section is below Threads and never reorders or counts in 'Recently finished'.",
			],
			[
				"bulk-05-open-imported",
				"Opening an imported chat shows its history ('Imported from Codex') with a follow-up box.",
				"The composer offers 'This computer / Cloud' and no model is picked: sending from here was not proven in this pass.",
			],
			[
				"bulk-06-settings",
				"Settings > Import: the same card ('Imported 128 sessions', no button until new sessions appear) above the per-agent rows.",
				"Browse is per agent; 'Import new (n)' appears only when new sessions show up.",
			],
		],
	},
	{
		id: "onboarding",
		title: "Onboarding step",
		lead: "After GitHub and a model, one more row in the setup card: 'Bring your coding sessions'. One line per agent found, one button, skippable, never blocking.",
		shots: [
			[
				"new-04-composer",
				"The step above the new-chat composer once GitHub and a model are done: counts per agent, 'Choose sessions', 'Not now', 'Hide'.",
				"The card appears after the scan finishes; the first time on a device the composer moves down by the card height (later launches hold the place).",
			],
			[
				"new-all-04-composer",
				"The same with every agent present: the line truncates instead of wrapping.",
				"Cursor and others are cut off; the dialog and Settings show them all.",
			],
			[
				"new-02-dialog-from-step",
				"'Choose sessions' opens the same dialog the composer uses.",
				"",
			],
			[
				"new-03-continuing-from-step",
				"A session chosen: the card is done, the chip and thread show in the composer, on This computer.",
				"",
			],
		],
	},
	{
		id: "settings",
		title: "Settings tab",
		lead: "Settings > Import on the desktop app becomes 'Coding sessions': a row per agent (mark, name, count, Browse), a refresh, the folders it looks in as a tooltip.",
		shots: [
			[
				"new-08-settings-import",
				"All agents with sessions, or none found, in the app's own Settings rows.",
				"",
			],
			[
				"new-all-08-settings-import",
				"With every agent present on the computer.",
				"",
			],
			[
				"new-09-settings-browse",
				"Browse opens the shared dialog filtered to that agent.",
				"",
			],
			[
				"new-10-continuing-from-settings",
				"Choosing a session closes Settings and opens a new chat that continues it.",
				"",
			],
		],
	},
	{
		id: "dialog",
		title: "Dialog",
		lead: "One lazy dialog for the composer, the setup step and Settings. Titled 'Continue a session', or '<Agent> sessions' when opened from a Browse button.",
		shots: [
			[
				"new-06-dialog",
				"Opened from the composer's folder menu (unchanged).",
				"",
			],
			[
				"new-09-settings-browse",
				"Opened from Settings, filtered to one agent.",
				"",
			],
		],
	},
	{
		id: "preview",
		title: "Preview before first send",
		lead: "Whatever the entry point, the chosen session shows as a chip and its thread sits above the composer until the first message.",
		shots: [
			["new-07-continuing-preview", "From the composer.", ""],
			["new-03-continuing-from-step", "From the setup step.", ""],
			["new-10-continuing-from-settings", "From Settings.", ""],
		],
	},
	{
		id: "off",
		title: "Local storage off",
		lead: "With local storage off the step does not appear, and Settings says why in one line (the tooltip has the reason).",
		shots: [
			[
				"new-off-04-composer",
				"New chat with local storage off (server rollout off): no sessions step.",
				"",
			],
			[
				"new-off-08-settings-import",
				"Settings > Import: 'Turn on local storage to import sessions here.'",
				"Plain text with no button to turn local storage on; the reason is only in a tooltip.",
			],
		],
	},
];

const SIZES = [1440, 900, 420];
const figure = (name, caption, off) => {
	const imgs = SIZES.map((w) => [w, `${name}-${w}.png`]).filter(([, f]) =>
		has(f),
	);
	if (!imgs.length) return "";
	return `<figure>
${imgs.map(([w, f]) => `<div class="shot"><span class="size">${w === 1440 ? "1440x900" : w === 420 ? "420x800" : "900x700"}</span><img src="shots/${f}" alt="${caption.replace(/"/g, "&quot;")} (${w})" loading="lazy"></div>`).join("\n")}
<figcaption>${caption}${off ? `<p class="off"><b>What looks off:</b> ${off}</p>` : `<p class="off"><b>What looks off:</b> nothing noted.</p>`}</figcaption>
</figure>`;
};
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Import sessions UI</title>
<style>
:root{color-scheme:dark light;--bg:#0b0b0b;--fg:#ededed;--mut:#9a9a9a;--line:#262626;--card:#111}
@media(prefers-color-scheme:light){:root{--bg:#fff;--fg:#111;--mut:#666;--line:#e3e3e3;--card:#f7f7f7}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 -apple-system,system-ui,sans-serif}
main{max-width:1500px;margin:0 auto;padding:32px 24px 80px}
nav{display:flex;gap:16px;flex-wrap:wrap;margin:8px 0 28px;font-size:13px}
nav a{color:var(--mut);text-decoration:none}nav a:hover{color:var(--fg)}
h1{font-size:22px;margin:0}h2{font-size:18px;margin:48px 0 4px}
.lead{color:var(--mut);margin:0 0 20px;max-width:70ch}
figure{margin:0 0 32px}
.shot{display:inline-block;vertical-align:top;margin:0 12px 10px 0;border:1px solid var(--line);border-radius:10px;overflow:hidden;background:var(--card);max-width:100%}
.shot img{display:block;max-width:100%;height:auto}
.shot:first-of-type img{width:min(860px,100%)}
.shot:nth-of-type(2) img{width:min(560px,100%)}
.size{display:block;padding:4px 10px;font-size:11px;color:var(--mut);border-bottom:1px solid var(--line)}
figcaption{max-width:90ch;margin-top:4px}
.off{margin:4px 0 0;font-size:13px;color:var(--mut)}
</style></head><body><main>
<h1>Import sessions UI (desktop)</h1>
<p class="lead"><b>Measured (hidden real Electron, fixture HOME, own profile and database):</b> 128 sessions imported in 13 to 20 s into 128 local chats under 7 folders; 300 sessions (322 on disk, cap 300, card says '300+') in 32 s. Typing during the import: key handled in p95 3 to 6 ms, max 9 ms (idle p95 9 ms; a hidden window throttles frames, so this is the renderer's answer to each key, not a drawn frame). Memory (the app and its children): 128 run 672 MB before, 693 peak, 633 after; 300 run 595 before, 754 peak, 682 after 5 s (the reader processes end; about 87 MB stays, in the store worker and page). The server's chat table did not change (28 rows before and after).</p>
<p class="lead">Page screenshots of the real desktop app on a throwaway profile and database, with a fixture of fake sessions (Claude Code 32, Codex 120; other agents on the last Settings shot). Nothing leaves the computer.</p>
<nav>${SECTIONS.map((s) => `<a href="#${s.id}">${s.title}</a>`).join("")}</nav>
${SECTIONS.map(
	(s) => `<section id="${s.id}"><h2>${s.title}</h2><p class="lead">${s.lead}</p>
${s.shots.map(([n, c, o]) => figure(n, c, o)).join("\n")}</section>`,
).join("\n")}
</main></body></html>`;
writeFileSync(join(review, "index.html"), html);
console.log(join(review, "index.html"));
