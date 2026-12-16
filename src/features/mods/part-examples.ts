import type { ExampleMod } from "./examples";

/**
 * Example mods that draw a built-in part their own way (mod API 2, part
 * slots). Each is complete and readable, uses only the public API
 * (`ytimesy.part.onInput`, `ytimesy.app.*`) and the theme tokens, and falls
 * back to the built-in part by itself if it ever fails.
 */

const manifest = (value: Record<string, unknown>) =>
	`${JSON.stringify({ version: "1.0.0", api: 2, ...value }, null, 2)}\n`;

/** Shared look: the app's tokens, quiet rows, no borders where space will do. */
const BASE_CSS = `body{padding:0;margin:0}
*{box-sizing:border-box}
:root{--hover:color-mix(in srgb,var(--app-text) 6%,transparent);--soft:color-mix(in srgb,var(--app-text) 4%,transparent);--line:color-mix(in srgb,var(--app-text) 9%,transparent)}
button{all:unset;box-sizing:border-box;cursor:pointer}
button:focus-visible{outline:2px solid var(--app-accent);outline-offset:-2px;border-radius:6px}
.muted{color:var(--app-text-muted)}
`;

const threadList: ExampleMod = {
	id: "focus-list",
	name: "Focus list",
	line: "A calmer thread list: what needs you first, then the rest.",
	files: {
		"mod.json": manifest({
			id: "focus-list",
			name: "Focus list",
			description:
				"Draws the thread list in three quiet groups, with a filter.",
			capabilities: ["threads.read"],
			slots: [
				{
					type: "part",
					id: "list",
					title: "Focus list",
					part: "thread-list",
					entry: "list.html",
				},
			],
		}),
		"list.html": `<link rel="stylesheet" href="list.css">
<div class="filter"><input id="filter" placeholder="Filter" aria-label="Filter threads" autocomplete="off"></div>
<div id="groups"></div>
<script src="list.js"></script>
`,
		"list.css": `${BASE_CSS}
body{padding:2px 6px 8px}
.filter{padding:2px 2px 8px}
.filter input{width:100%;height:28px;padding:0 10px;border-radius:8px;border:1px solid var(--line);background:var(--soft);font-size:12px}
.filter input:focus{outline:none;border-color:color-mix(in srgb,var(--app-accent) 60%,transparent)}
h4{margin:10px 8px 4px;font:600 10.5px/1 inherit;letter-spacing:.06em;text-transform:uppercase;color:var(--app-text-muted);display:flex;gap:6px;align-items:center}
h4 .count{font-weight:500;opacity:.7}
.row{display:grid;grid-template-columns:10px 1fr auto;align-items:center;gap:10px;width:100%;padding:7px 8px;border-radius:8px}
.row:hover{background:var(--hover)}
.row[aria-current="page"]{background:color-mix(in srgb,var(--app-accent) 14%,transparent)}
.dot{width:7px;height:7px;border-radius:50%;background:color-mix(in srgb,var(--app-text) 22%,transparent)}
.dot[data-status="working"]{background:var(--app-accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--app-accent) 20%,transparent)}
.dot[data-status="needs-you"]{background:#f5a524}
.text{min-width:0}
.title{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:13px}
.meta{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11.5px;color:var(--app-text-muted);margin-top:2px}
.when{font-size:11px;color:var(--app-text-muted);font-variant-numeric:tabular-nums}
.pin{font-size:10px;color:var(--app-text-muted);margin-right:4px}
.empty{padding:18px 8px;color:var(--app-text-muted);font-size:12px}
`,
		"list.js": `const GROUPS = [
	{ status: "needs-you", label: "Needs you" },
	{ status: "working", label: "Working" },
	{ status: "done", label: "Recent" },
];
let input = { threads: [] };
const filter = document.getElementById("filter");
const groups = document.getElementById("groups");

function ago(when) {
	if (!when) return "";
	const minutes = Math.round((Date.now() - new Date(when).getTime()) / 60000);
	if (!(minutes >= 0)) return "";
	if (minutes < 1) return "now";
	if (minutes < 60) return minutes + "m";
	if (minutes < 1440) return Math.round(minutes / 60) + "h";
	return Math.round(minutes / 1440) + "d";
}

function row(thread) {
	const button = document.createElement("button");
	button.className = "row";
	if (thread.selected) button.setAttribute("aria-current", "page");
	button.title = thread.title;
	const dot = document.createElement("span");
	dot.className = "dot";
	dot.dataset.status = thread.status;
	const text = document.createElement("span");
	text.className = "text";
	const title = document.createElement("span");
	title.className = "title";
	if (thread.pinned) {
		const pin = document.createElement("span");
		pin.className = "pin";
		pin.textContent = "Pinned";
		title.append(pin);
	}
	title.append(thread.title || "Untitled");
	const meta = document.createElement("span");
	meta.className = "meta";
	meta.textContent = [thread.project, thread.branch].filter(Boolean).join(" · ");
	text.append(title, meta);
	const when = document.createElement("span");
	when.className = "when";
	when.textContent = ago(thread.updatedAt);
	button.append(dot, text, when);
	button.onclick = () => ytimesy.app.openThread(thread.id).catch(() => {});
	return button;
}

function draw() {
	const words = filter.value.trim().toLowerCase();
	const shown = input.threads.filter((thread) =>
		!words || (thread.title + " " + (thread.project || "")).toLowerCase().includes(words),
	);
	groups.replaceChildren();
	for (const group of GROUPS) {
		const list = shown.filter((thread) => thread.status === group.status);
		if (!list.length) continue;
		const heading = document.createElement("h4");
		heading.textContent = group.label;
		const count = document.createElement("span");
		count.className = "count";
		count.textContent = String(list.length);
		heading.append(count);
		groups.append(heading, ...list.map(row));
	}
	if (!shown.length) {
		const empty = document.createElement("p");
		empty.className = "empty";
		empty.textContent = words ? "No threads match." : "No threads yet.";
		groups.append(empty);
	}
}

filter.oninput = draw;
ytimesy.part.onInput((next) => {
	input = next;
	draw();
});
`,
	},
};

const csvViewer: ExampleMod = {
	id: "csv-table",
	name: "CSV table",
	line: "Opens .csv and .tsv files as a sortable table.",
	files: {
		"mod.json": manifest({
			id: "csv-table",
			name: "CSV table",
			description: "Shows .csv and .tsv files as a table you can sort.",
			capabilities: ["files.read"],
			slots: [
				{
					type: "part",
					id: "table",
					title: "Table",
					part: "file-viewer",
					extensions: ["csv", "tsv"],
					entry: "table.html",
				},
			],
		}),
		"table.html": `<link rel="stylesheet" href="table.css">
<div class="wrap"><table id="table"><thead></thead><tbody></tbody></table></div>
<footer id="foot" class="muted"></footer>
<script src="csv.js"></script>
<script src="table.js"></script>
`,
		"table.css": `${BASE_CSS}
html,body{height:100%}
body{display:flex;flex-direction:column;font-size:12.5px}
.wrap{flex:1;overflow:auto}
table{border-collapse:separate;border-spacing:0;min-width:100%;font-variant-numeric:tabular-nums}
th,td{padding:6px 12px;text-align:left;white-space:nowrap;max-width:360px;overflow:hidden;text-overflow:ellipsis;border-bottom:1px solid var(--line)}
th{position:sticky;top:0;z-index:1;background:var(--app-bg);font-weight:600;font-size:11.5px;color:var(--app-text-muted);user-select:none}
th button{display:inline-flex;gap:6px;align-items:center}
th[aria-sort] button{color:var(--app-text)}
th .arrow{font-size:9px;opacity:.8}
td.num,th.num{text-align:right}
tbody tr:nth-child(even) td{background:var(--soft)}
tbody tr:hover td{background:var(--hover)}
td.index,th.index{color:var(--app-text-muted);text-align:right;width:1%}
footer{padding:7px 12px;font-size:11.5px;border-top:1px solid var(--line)}
`,
		"csv.js": `/** RFC 4180 with the delimiter given: quotes, doubled quotes and new lines inside quotes. */
function parseDelimited(text, delimiter) {
	const rows = [];
	let row = [], cell = "", quoted = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quoted) {
			if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
			else if (c === '"') quoted = false;
			else cell += c;
		} else if (c === '"' && cell === "") quoted = true;
		else if (c === delimiter) { row.push(cell); cell = ""; }
		else if (c === "\\n" || c === "\\r") {
			if (c === "\\r" && text[i + 1] === "\\n") i++;
			row.push(cell); rows.push(row); row = []; cell = "";
		} else cell += c;
	}
	if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
	return rows;
}
`,
		"table.js": `const table = document.getElementById("table");
const foot = document.getElementById("foot");
const MAX_ROWS = 5000;
let header = [], body = [], numeric = [], sort = { column: -1, up: true }, note = "";

const isNumber = (value) => value.trim() !== "" && !Number.isNaN(Number(value.replace(/,/g, "")));

function draw() {
	const head = document.createElement("tr");
	const corner = document.createElement("th");
	corner.className = "index";
	corner.textContent = "#";
	head.append(corner);
	header.forEach((name, column) => {
		const th = document.createElement("th");
		if (numeric[column]) th.className = "num";
		if (sort.column === column) th.setAttribute("aria-sort", sort.up ? "ascending" : "descending");
		const button = document.createElement("button");
		button.textContent = name || "Column " + (column + 1);
		if (sort.column === column) {
			const arrow = document.createElement("span");
			arrow.className = "arrow";
			arrow.textContent = sort.up ? "▲" : "▼";
			button.append(arrow);
		}
		button.onclick = () => {
			sort = { column, up: sort.column === column ? !sort.up : true };
			draw();
		};
		th.append(button);
		head.append(th);
	});
	table.tHead.replaceChildren(head);
	const rows = body.map((cells, index) => ({ cells, index }));
	if (sort.column >= 0) {
		const c = sort.column;
		rows.sort((a, b) => {
			const x = a.cells[c] ?? "", y = b.cells[c] ?? "";
			const order = numeric[c]
				? Number(x.replace(/,/g, "")) - Number(y.replace(/,/g, ""))
				: x.localeCompare(y, undefined, { numeric: true, sensitivity: "base" });
			return sort.up ? order : -order;
		});
	}
	const fragment = document.createDocumentFragment();
	for (const { cells, index } of rows.slice(0, MAX_ROWS)) {
		const tr = document.createElement("tr");
		const number = document.createElement("td");
		number.className = "index";
		number.textContent = String(index + 1);
		tr.append(number);
		header.forEach((_, column) => {
			const td = document.createElement("td");
			if (numeric[column]) td.className = "num";
			td.textContent = cells[column] ?? "";
			td.title = cells[column] ?? "";
			tr.append(td);
		});
		fragment.append(tr);
	}
	table.tBodies[0].replaceChildren(fragment);
	foot.textContent = body.length.toLocaleString() + " rows · " + header.length + " columns" +
		(body.length > MAX_ROWS ? " · first " + MAX_ROWS.toLocaleString() + " shown" : "") + note;
}

ytimesy.part.onInput((file) => {
	const rows = parseDelimited(file.text, file.extension === "tsv" ? "\\t" : ",");
	header = rows[0] || [];
	body = rows.slice(1).filter((row) => row.some((cell) => cell !== ""));
	numeric = header.map((_, column) => {
		const values = body.map((row) => row[column] ?? "").filter((value) => value.trim() !== "");
		return values.length > 0 && values.every(isNumber);
	});
	note = file.truncated ? " · file cut at 512 KB" : "";
	draw();
});
`,
	},
};

const startScreen: ExampleMod = {
	id: "start-screen",
	name: "Start screen",
	line: "A new-thread screen with starters and your latest threads.",
	files: {
		"mod.json": manifest({
			id: "start-screen",
			name: "Start screen",
			description:
				"Starters that fill the message box, and the threads you were in.",
			capabilities: ["composer.insert", "threads.read"],
			slots: [
				{
					type: "part",
					id: "start",
					title: "Start screen",
					part: "new-thread",
					entry: "start.html",
				},
			],
		}),
		"start.html": `<link rel="stylesheet" href="start.css">
<main>
	<h1 id="title">New thread</h1>
	<div class="starters" id="starters"></div>
	<section id="recent-section" hidden>
		<h2>Continue</h2>
		<div id="recent"></div>
	</section>
</main>
<script src="start.js"></script>
`,
		"start.css": `${BASE_CSS}
main{max-width:640px;margin:0 auto;padding:8px 4px 16px}
h1{font-size:20px;font-weight:600;letter-spacing:-.01em;margin:4px 0 14px;text-align:center}
.starters{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.starter{display:block;padding:12px 14px;border-radius:12px;border:1px solid var(--line);background:var(--soft);transition:background .12s,border-color .12s}
.starter:hover{background:var(--hover);border-color:color-mix(in srgb,var(--app-text) 16%,transparent)}
.starter strong{display:block;font-size:13px;font-weight:600;margin-bottom:3px}
.starter span{display:block;font-size:12px;color:var(--app-text-muted);line-height:1.4}
h2{font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--app-text-muted);margin:20px 4px 6px}
.thread{display:flex;justify-content:space-between;gap:12px;width:100%;padding:7px 10px;border-radius:8px;font-size:13px}
.thread:hover{background:var(--hover)}
.thread .name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.thread .project{flex:none;font-size:12px;color:var(--app-text-muted)}
@media (max-width:480px){.starters{grid-template-columns:1fr}}
`,
		"start.js": `const STARTERS = [
	{ title: "Fix a bug", line: "Describe what goes wrong and where.", text: "Fix this bug: " },
	{ title: "Write tests", line: "Cover the code you point at.", text: "Write tests for " },
	{ title: "Explain code", line: "How a part of the project works.", text: "Explain how this works: " },
	{ title: "Review changes", line: "Read the branch and list risks.", text: "Review the changes on this branch and list anything risky." },
];
const starters = document.getElementById("starters");
for (const starter of STARTERS) {
	const button = document.createElement("button");
	button.className = "starter";
	const title = document.createElement("strong");
	title.textContent = starter.title;
	const line = document.createElement("span");
	line.textContent = starter.line;
	button.append(title, line);
	button.onclick = () => ytimesy.composer.insert(starter.text).catch(() => {});
	starters.append(button);
}
ytimesy.part.onInput((input) => {
	document.getElementById("title").textContent = input.project
		? "New thread in " + input.project
		: "New thread";
	const recent = (input.recent || []).slice(0, 5);
	document.getElementById("recent-section").hidden = recent.length === 0;
	document.getElementById("recent").replaceChildren(...recent.map((thread) => {
		const button = document.createElement("button");
		button.className = "thread";
		const name = document.createElement("span");
		name.className = "name";
		name.textContent = thread.title || "Untitled";
		const project = document.createElement("span");
		project.className = "project";
		project.textContent = thread.project || "";
		button.append(name, project);
		button.onclick = () => ytimesy.app.openThread(thread.id).catch(() => {});
		return button;
	}));
});
`,
	},
};

const splitDiff: ExampleMod = {
	id: "split-diff",
	name: "Split diff",
	line: "Shows each changed file side by side: before and after.",
	files: {
		"mod.json": manifest({
			id: "split-diff",
			name: "Split diff",
			description: "Draws diffs in two columns, old on the left.",
			capabilities: ["files.read"],
			slots: [
				{
					type: "part",
					id: "split",
					title: "Split diff",
					part: "diff",
					entry: "split.html",
				},
			],
		}),
		"split.html": `<link rel="stylesheet" href="split.css">
<div id="diff"></div>
<script src="split.js"></script>
`,
		"split.css": `${BASE_CSS}
body{font:12px/1.55 var(--app-font-mono,ui-monospace,monospace)}
#diff{overflow-x:auto}
table{width:100%;border-collapse:collapse;table-layout:fixed}
td{padding:0 8px;white-space:pre;overflow:hidden;text-overflow:ellipsis;vertical-align:top}
td.n{width:44px;text-align:right;color:var(--app-text-muted);opacity:.7;user-select:none;padding-right:10px}
td.del{background:color-mix(in srgb,#f85149 14%,transparent)}
td.add{background:color-mix(in srgb,#3fb950 14%,transparent)}
td.n.del{background:color-mix(in srgb,#f85149 22%,transparent)}
td.n.add{background:color-mix(in srgb,#3fb950 22%,transparent)}
td.blank{background:var(--soft)}
td.side{border-left:1px solid var(--line)}
tr.gap td{padding:4px 8px;color:var(--app-text-muted);background:var(--soft);font-family:inherit;text-align:center}
`,
		"split.js": `function cells(tr, number, text, kind, side) {
	const n = document.createElement("td");
	n.className = "n " + kind + (side ? " side" : "");
	n.textContent = number == null ? "" : String(number);
	const code = document.createElement("td");
	code.className = kind;
	code.textContent = text == null ? "" : text;
	tr.append(n, code);
}

ytimesy.part.onInput((diff) => {
	const table = document.createElement("table");
	diff.hunks.forEach((hunk, index) => {
		if (index > 0) {
			const gap = document.createElement("tr");
			gap.className = "gap";
			const td = document.createElement("td");
			td.colSpan = 4;
			td.textContent = "···";
			gap.append(td);
			table.append(gap);
		}
		const lines = hunk.lines;
		for (let i = 0; i < lines.length; ) {
			if (lines[i].kind === "ctx") {
				const tr = document.createElement("tr");
				cells(tr, lines[i].oldNumber, lines[i].text, "", false);
				cells(tr, lines[i].newNumber, lines[i].text, "", true);
				table.append(tr);
				i++;
				continue;
			}
			const dels = [], adds = [];
			while (i < lines.length && lines[i].kind === "del") dels.push(lines[i++]);
			while (i < lines.length && lines[i].kind === "add") adds.push(lines[i++]);
			for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
				const tr = document.createElement("tr");
				const d = dels[k], a = adds[k];
				cells(tr, d ? d.oldNumber : null, d ? d.text : null, d ? "del" : "blank", false);
				cells(tr, a ? a.newNumber : null, a ? a.text : null, a ? "add" : "blank", true);
				table.append(tr);
			}
		}
	});
	document.getElementById("diff").replaceChildren(table);
});
`,
	},
};

const csvBlocks: ExampleMod = {
	id: "csv-blocks",
	name: "Tables in replies",
	line: "Adds a table above csv code blocks in replies.",
	files: {
		"mod.json": manifest({
			id: "csv-blocks",
			name: "Tables in replies",
			description: "Draws csv code blocks as a table, above the block itself.",
			slots: [
				{
					type: "part",
					id: "csv",
					title: "Table",
					part: "code-block",
					languages: ["csv"],
					mode: "decorate",
					entry: "block.html",
				},
			],
		}),
		"block.html": `<link rel="stylesheet" href="block.css">
<div class="card"><table id="table"></table></div>
<script src="block.js"></script>
`,
		"block.css": `${BASE_CSS}
body{padding:2px 0}
.card{border:1px solid var(--line);border-radius:10px;overflow:auto;max-height:360px}
table{border-collapse:collapse;width:100%;font-size:12.5px;font-variant-numeric:tabular-nums}
th,td{padding:6px 12px;text-align:left;white-space:nowrap;border-bottom:1px solid var(--line)}
th{position:sticky;top:0;background:var(--app-surface);font-weight:600;color:var(--app-text-muted);font-size:11.5px}
tr:last-child td{border-bottom:0}
td.num{text-align:right}
`,
		"block.js": `function split(line) {
	const out = []; let cell = "", quoted = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (quoted) { if (c === '"' && line[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
		else if (c === '"' && cell === "") quoted = true;
		else if (c === ",") { out.push(cell); cell = ""; }
		else cell += c;
	}
	out.push(cell);
	return out;
}
ytimesy.part.onInput((block) => {
	const rows = block.code.split(/\\r?\\n/).filter((line) => line.trim() !== "").slice(0, 200).map(split);
	const table = document.getElementById("table");
	table.replaceChildren();
	rows.forEach((cells, index) => {
		const tr = document.createElement("tr");
		for (const value of cells) {
			const cell = document.createElement(index === 0 ? "th" : "td");
			cell.textContent = value;
			if (index > 0 && value.trim() !== "" && !Number.isNaN(Number(value))) cell.className = "num";
			tr.append(cell);
		}
		table.append(tr);
	});
});
`,
	},
};

export const PART_EXAMPLE_MODS: readonly ExampleMod[] = [
	threadList,
	csvViewer,
	startScreen,
	splitDiff,
	csvBlocks,
];
