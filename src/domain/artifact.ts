import { z } from "zod";
import { labelEvery } from "./artifact-visual";

/**
 * Inline artifacts: a rich card the model writes straight into a chat
 * message as a fenced block,
 *
 *     ```artifact
 *     { "type": "stat", "stats": [{ "label": "Stars", "value": 10 }] }
 *     ```
 *
 * The block is typed JSON, never code: this module validates it with one
 * schema (unknown fields dropped, text cleaned and truncated, lists cut to
 * their limits), and the chat draws it with React from those numbers. Only
 * the `html` type carries markup, and that goes to the canvas's sandboxed
 * frame (no network, opaque origin), never into the app's page. The block
 * stays in the message text, so the transcript persists it with nothing
 * new to store, and every runner can write one with no tool.
 */
export const ARTIFACT_FENCE = "artifact";
/** The most characters of a typed spec (about 64 KB). */
export const ARTIFACT_SPEC_LIMIT = 64_000;
/** The most characters of an HTML card's markup (about 200 KB). */
export const ARTIFACT_HTML_LIMIT = 200_000;
export const ARTIFACT_LIMITS = {
	title: 80,
	label: 80,
	tabName: 40,
	cell: 500,
	text: 200,
	stats: 8,
	series: 6,
	points: 200,
	columns: 12,
	rows: 200,
	tabs: 6,
	items: 24,
	htmlHeight: { min: 120, max: 640, fallback: 280 },
} as const;

/** The series colours: the app's blue first, then a muted teal, amber, violet, rose and grey. */
export const ARTIFACT_SERIES_COLORS = [
	"#4f8ff7",
	"#3fb8a5",
	"#d9a441",
	"#9b7ef0",
	"#e0607e",
	"#8a8f98",
] as const;

// Control characters and the bidirectional overrides that make text read
// differently from how it is stored.
const UNSAFE_TEXT =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: this strips them.
	/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g;
const clean = (value: string, max: number) =>
	value.replace(UNSAFE_TEXT, "").trim().slice(0, max);
const text = (max: number) => z.string().transform((v) => clean(v, max));
const list = <T extends z.ZodType>(item: T, max: number, min = 0) =>
	z
		.array(item)
		.min(min)
		.transform((values) => values.slice(0, max));
const finite = z.number().finite();
const version = z.literal(1).optional();

const statItem = z.object({
	label: text(ARTIFACT_LIMITS.label),
	value: z.union([text(24), finite]),
	delta: text(16).optional(),
	note: text(200).optional(),
});

/** One typed panel; `extra` adds the fields a position needs (a title, a tab name). */
function panels<Extra extends z.ZodRawShape>(extra: Extra) {
	const chart = (type: "bar" | "line") =>
		z
			.object({
				...extra,
				type: z.literal(type),
				x: list(text(24), ARTIFACT_LIMITS.points, 1),
				series: list(
					z.object({
						name: text(ARTIFACT_LIMITS.label),
						y: list(finite, ARTIFACT_LIMITS.points, 1),
					}),
					ARTIFACT_LIMITS.series,
					1,
				),
			})
			.refine(
				(spec) => {
					// `spec` is generic in `extra`, so read the two fields it always has.
					const { x, series } = spec as unknown as {
						x: unknown[];
						series: { y: unknown[] }[];
					};
					return series.every((s) => s.y.length === x.length);
				},
				{
					message: "Every series needs one value per x label.",
				},
			);
	return [
		z.object({
			...extra,
			type: z.literal("stat"),
			stats: list(statItem, ARTIFACT_LIMITS.stats, 1),
		}),
		chart("bar"),
		chart("line"),
		z.object({
			...extra,
			type: z.literal("table"),
			columns: list(text(ARTIFACT_LIMITS.label), ARTIFACT_LIMITS.columns, 1),
			rows: list(
				list(
					z.union([text(ARTIFACT_LIMITS.cell), finite, z.null()]),
					ARTIFACT_LIMITS.columns,
				),
				ARTIFACT_LIMITS.rows,
			),
		}),
		z.object({
			...extra,
			type: z.literal("timeline"),
			events: list(
				z.object({
					label: text(160),
					at: text(24).optional(),
					detail: text(ARTIFACT_LIMITS.text).optional(),
					status: z.enum(["done", "active", "todo"]).optional(),
				}),
				ARTIFACT_LIMITS.items,
				1,
			),
		}),
		z.object({
			...extra,
			type: z.literal("checklist"),
			items: list(
				z.object({
					text: text(400),
					done: z.boolean().optional(),
				}),
				ARTIFACT_LIMITS.items,
				1,
			),
		}),
	] as const;
}

const title = { v: version, title: text(ARTIFACT_LIMITS.title).optional() };
const tab = panels({ name: text(ARTIFACT_LIMITS.tabName) });
/** The height an inline HTML card takes for its measured content: fits it, up to the maximum (it scrolls beyond). */
export const clampFrameHeight = (height: number) =>
	Math.min(ARTIFACT_LIMITS.htmlHeight.max, Math.max(40, Math.ceil(height)));
const clamp = (height: number) =>
	Math.min(
		ARTIFACT_LIMITS.htmlHeight.max,
		Math.max(ARTIFACT_LIMITS.htmlHeight.min, Math.round(height)),
	);

const artifactSchema = z.discriminatedUnion("type", [
	...panels(title),
	z.object({
		...title,
		type: z.literal("html"),
		html: z.string().max(ARTIFACT_HTML_LIMIT),
		height: finite.transform(clamp).optional(),
	}),
	z.object({
		...title,
		type: z.literal("dashboard"),
		stats: list(statItem, ARTIFACT_LIMITS.stats).optional(),
		tabs: list(z.discriminatedUnion("type", tab), ARTIFACT_LIMITS.tabs, 1),
	}),
]);

export type Artifact = z.output<typeof artifactSchema>;
export type ArtifactPanel = Extract<
	Artifact,
	{ type: "stat" | "bar" | "line" | "table" | "timeline" | "checklist" }
>;
export type ArtifactTab = z.output<(typeof tab)[number]>;
export type ArtifactStat = z.output<typeof statItem>;
export type ArtifactChart = Extract<ArtifactPanel, { type: "bar" | "line" }>;

export type ArtifactParse =
	| { readonly status: "ready"; readonly artifact: Artifact }
	| { readonly status: "building" }
	| { readonly status: "invalid"; readonly reason: string };

/**
 * A block's source as a card. While the reply streams, JSON that has not
 * closed yet is "building" (a placeholder), never an error; once it has
 * settled, the same text is "invalid" and the chat shows it as plain code.
 */
export function parseArtifact(
	source: string,
	options: { streaming?: boolean } = {},
): ArtifactParse {
	if (source.length > ARTIFACT_HTML_LIMIT + 4_000)
		return { status: "invalid", reason: "Too large." };
	let json: unknown;
	try {
		json = JSON.parse(source);
	} catch {
		return options.streaming
			? { status: "building" }
			: { status: "invalid", reason: "Not valid JSON." };
	}
	const result = artifactSchema.safeParse(json);
	if (!result.success)
		return {
			status: "invalid",
			reason: result.error.issues[0]?.message ?? "Not a known artifact.",
		};
	if (result.data.type !== "html" && source.length > ARTIFACT_SPEC_LIMIT)
		return { status: "invalid", reason: "Too large." };
	return { status: "ready", artifact: result.data };
}

/** Whether Markdown holds an artifact fence (such a reply is drawn by the live renderer). */
export function hasArtifactFence(markdown: string): boolean {
	return /^[ \t]*(?:`{3,}|~{3,})[ \t]*artifact\b/im.test(markdown);
}

/**
 * Makes a block whose JSON sits on the tag line a normal fence: the body
 * moves to the next line and a closing fence at the end of that line gets its
 * own line. Without it Markdown reads such a block as an empty code block.
 */
export function normalizeArtifactFences(markdown: string): string {
	if (!markdown.includes("artifact")) return markdown;
	return markdown.replace(
		/^([ \t]*)(`{3,}|~{3,})[ \t]*artifact[ \t]*(\{[^\n]*?)[ \t]*(\2)?[ \t]*$/gim,
		(_all, indent: string, fence: string, body: string, closing?: string) =>
			`${indent}${fence}artifact\n${indent}${body}${closing ? `\n${indent}${fence}` : ""}`,
	);
}

export const artifactKind = (artifact: Artifact): string =>
	artifact.type === "html"
		? "HTML"
		: artifact.type === "dashboard"
			? "Dashboard"
			: artifact.type[0].toUpperCase() + artifact.type.slice(1);

/** The one rule that keeps artifacts and canvases apart; every route's guidance carries it. */
export const ARTIFACT_VS_CANVAS =
	"Use an inline artifact (a fenced artifact block) for a quick comparison, a few numbers, a summary table, one chart, a small timeline or checklist, or one designed visual such as a flow or an annotated comparison (an html card), all of which belong in the message; use a canvas for a standalone document or page that the user opens in the canvas panel (a mockup, UI prototype, dashboard page, multi-screen diagram, interactive explorer, long report). Never put a single table or chart into a canvas just to show it, and never call an artifact a canvas. When the person asks for one by name (a canvas, or an inline card, table or chart), use that one, whatever the size: they are separate, and the person decides.";

/** How a model designs an html card; the page already carries the kit (canvas-kit.ts). */
export const ARTIFACT_HTML_GUIDE = `Choose by shape: a list of rows with columns or states (tasks, options with attributes, costs) is a typed "table" card, its state column draws as pills; html is for flows, diagrams, annotated visuals, and designed side-by-side comparisons of at most 3 items with 3 or 4 attributes. The page has the app theme built in, so use it, not your own colors: variables --yt-bg, --yt-surface, --yt-border, --yt-text, --yt-text-2, --yt-muted, --yt-accent, --yt-good, --yt-warn, --yt-bad, --yt-info, --yt-c1..c6; classes yt-card, yt-grid (at most 2 columns at 640px), yt-stack, yt-row, yt-kv (label left, value right: use it for every label and value pair), yt-stat, yt-pill (good|bad|warn|info|neutral; at most 3 words, put long text in a muted line below), yt-table inside yt-scroll, yt-label, yt-muted, yt-mono; <div data-yt-chart='{"type":"bar","x":["A","B"],"series":[{"name":"Cost","y":[3,5]}]}'></div> draws a chart and <div data-yt-spark='[3,5,4]'></div> a sparkline. Design it: a type scale (12, 14, 20, 28 px), one accent plus status colors, annotate the one point that matters, whitespace not borders, one column under 560px, no external requests, no emoji. Never set font-family, body color, background, fixed widths or negative margins. Keep it under about 480px tall: short labels, no paragraphs. Leave height out.`;

/** The few lines of system guidance every runner gets. */
export function artifactInstructions(): string {
	return `Artifacts: ${ARTIFACT_VS_CANVAS} An artifact is a fenced block whose language is artifact and whose body is one JSON object: the \`\`\`artifact tag alone on its line, the JSON on the next lines, the closing \`\`\` on its own line (never all on one line). Examples: "a chart of weekly signups" is one "bar" or "line" artifact; "summarize these plans as a table" is one "table"; "show how a request flows through our system" or "compare three options so I can decide" is one rich "html" artifact. Example block:
\`\`\`artifact
{"type":"dashboard","title":"Launch, first 5 hours","stats":[{"label":"Views","value":2436},{"label":"Visitors","value":70}],"tabs":[{"name":"Traffic","type":"bar","x":["0h","1h","2h"],"series":[{"name":"Views","y":[210,640,590]}]},{"name":"Pages","type":"table","columns":["Page","Visitors"],"rows":[["/",41],["/docs",17]]}]}
\`\`\`
Types: "stat" (stats: label, value, optional delta and note; at most ${ARTIFACT_LIMITS.stats}), "bar" and "line" (x labels and series of name and y numbers, one y per x; at most ${ARTIFACT_LIMITS.series} series and ${ARTIFACT_LIMITS.points} points), "table" (columns and rows of text, numbers or null; at most ${ARTIFACT_LIMITS.columns} columns and ${ARTIFACT_LIMITS.rows} rows), "timeline" (events: label, optional at, detail and status done, active or todo), "checklist" (items: text, optional done), "dashboard" (optional stats and 1 to ${ARTIFACT_LIMITS.tabs} tabs, each a stat, bar, line, table, timeline or checklist panel with a name), and "html" (a title and one self-contained HTML document in html, up to ${Math.round(ARTIFACT_HTML_LIMIT / 1000)} KB, for diagrams and anything else the others cannot show; it runs sandboxed with no network, so inline all CSS, script and data). ${ARTIFACT_HTML_GUIDE}. Add a short "title". Use real numbers only, never invented ones; write plain text, not Markdown or HTML, in every field except html. One per answer, not for decoration, and still say the conclusion in a sentence. The JSON must be complete, with no comments; one that does not parse shows as code. A typed spec is at most ${Math.round(ARTIFACT_SPEC_LIMIT / 1000)} KB.`;
}

/* ---------- chart geometry (shared by the chat and the image export) ---------- */

export type ChartLayout = {
	readonly width: number;
	readonly height: number;
	readonly plot: { left: number; top: number; width: number; height: number };
	/** The width of one x slot, and the centre of every slot (shown label or not). */
	readonly step: number;
	readonly centers: readonly number[];
	readonly ticks: readonly { y: number; label: string; value: number }[];
	readonly xLabels: readonly { x: number; label: string }[];
	readonly bars: readonly {
		series: number;
		/** The x slot (the label index) the bar belongs to. */
		index: number;
		x: number;
		y: number;
		width: number;
		height: number;
	}[];
	readonly lines: readonly {
		series: number;
		points: readonly (readonly [number, number])[];
		path: string;
	}[];
};

export const formatNumber = (value: number) =>
	value.toLocaleString("en-US", { maximumFractionDigits: 2 });
const compact = (value: number) =>
	value.toLocaleString("en-US", {
		notation: "compact",
		maximumFractionDigits: 1,
	});
const round = (value: number) => Math.round(value * 10) / 10;

/** Round axis values (0, 250, 500, 750) that cover the data, at most 5 gridlines. */
function niceScale(low: number, high: number) {
	const raw = (high - low) / 3 || 1;
	const power = 10 ** Math.floor(Math.log10(raw));
	const step = ([1, 2, 2.5, 5, 10].find((m) => m * power >= raw) ?? 10) * power;
	const first = Math.floor(low / step) * step;
	const last = Math.ceil(high / step) * step;
	const ticks: number[] = [];
	for (let v = first; v <= last + step / 2 && ticks.length < 6; v += step)
		ticks.push(Math.round(v * 1e6) / 1e6);
	return { low: first, high: ticks.at(-1) ?? last, ticks };
}

export function chartLayout(
	chart: ArtifactChart,
	width: number,
	height: number,
): ChartLayout {
	const plot = { left: 44, top: 22, width: width - 52, height: height - 50 };
	const values = chart.series.flatMap((s) => s.y);
	const scale = niceScale(Math.min(0, ...values), Math.max(0, ...values));
	const range = scale.high - scale.low || 1;
	const yOf = (value: number) =>
		round(plot.top + plot.height * (1 - (value - scale.low) / range));
	const count = chart.x.length;
	const step = plot.width / count;
	const ticks = scale.ticks.map((value) => ({
		y: yOf(value),
		value,
		label: compact(value),
	}));
	const every = Math.max(1, Math.ceil(count / 10), labelEvery(chart.x, step));
	const centers = chart.x.map((_, i) => round(plot.left + step * (i + 0.5)));
	const xLabels = chart.x.flatMap((label, i) =>
		i % every === 0 ? [{ x: centers[i], label }] : [],
	);
	const bars: ChartLayout["bars"][number][] = [];
	const lines: ChartLayout["lines"][number][] = [];
	chart.series.forEach((series, s) => {
		if (chart.type === "bar") {
			const barWidth = Math.min(56, (step * 0.55) / chart.series.length);
			const groupWidth = barWidth * chart.series.length;
			series.y.forEach((value, i) => {
				const top = yOf(Math.max(value, 0));
				const bottom = yOf(Math.min(value, 0));
				bars.push({
					series: s,
					index: i,
					x: round(centers[i] - groupWidth / 2 + barWidth * s),
					y: top,
					width: round(
						Math.max(1, barWidth - (chart.series.length > 1 ? 2 : 0)),
					),
					height: round(Math.max(1, bottom - top)),
				});
			});
		} else {
			const points = series.y.map(
				(value, i) =>
					[round(plot.left + step * (i + 0.5)), yOf(value)] as const,
			);
			lines.push({
				series: s,
				points,
				path: points
					.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x} ${y}`)
					.join(" "),
			});
		}
	});
	return { width, height, plot, step, centers, ticks, xLabels, bars, lines };
}

/* ---------- static export: one SVG, and the document the canvas panel shows ---------- */

const esc = (value: string) =>
	value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
const clip = (value: string, max: number) =>
	value.length > max ? `${value.slice(0, max - 1)}…` : value;
export const statValue = (stat: ArtifactStat) =>
	typeof stat.value === "number" ? formatNumber(stat.value) : stat.value;
export const cellText = (cell: string | number | null) =>
	cell === null ? "" : typeof cell === "number" ? formatNumber(cell) : cell;

/** Word-wraps text into lines of at most `chars` characters; a word longer than a line is broken. */
export function wrapText(value: string, chars: number): string[] {
	const width = Math.max(1, chars);
	const lines: string[] = [];
	for (const para of value.split(/\r?\n/)) {
		let line = "";
		for (const word of para.split(/\s+/).filter(Boolean)) {
			let rest = word;
			while (rest.length > width) {
				if (line) {
					lines.push(line);
					line = "";
				}
				lines.push(rest.slice(0, width));
				rest = rest.slice(width);
			}
			if (!line) line = rest;
			else if (line.length + 1 + rest.length <= width) line += ` ${rest}`;
			else {
				lines.push(line);
				line = rest;
			}
		}
		lines.push(line);
	}
	return lines;
}

const INK = "#ededed";
const MUTED = "#939393";
const LINE = "#ffffff1f";
const FONT = "Inter, ui-sans-serif, system-ui, sans-serif";
const WIDTH = 640;
const PAD = 20;
const label = (
	x: number,
	y: number,
	value: string,
	options: {
		size?: number;
		fill?: string;
		weight?: number;
		anchor?: string;
	} = {},
) =>
	`<text x="${x}" y="${y}" font-size="${options.size ?? 12}" fill="${options.fill ?? INK}" font-weight="${options.weight ?? 400}" text-anchor="${options.anchor ?? "start"}">${esc(value)}</text>`;

/** Wrapped text, one <text> per line; `height` is the room it took. */
const paragraph = (
	x: number,
	y: number,
	value: string,
	chars: number,
	options: Parameters<typeof label>[3] = {},
) => {
	const lines = wrapText(value, chars);
	const step = Math.round((options.size ?? 12) * 1.3);
	return {
		svg: lines.map((line, i) => label(x, y + i * step, line, options)).join(""),
		height: lines.length * step,
	};
};

type Block = { svg: string; height: number };

function statBlock(stats: readonly ArtifactStat[]): Block {
	const perRow = Math.min(4, stats.length);
	const column = (WIDTH - PAD * 2) / perRow;
	const chars = Math.max(8, Math.floor((column - 8) / 6));
	const labels = stats.map((stat) => wrapText(stat.label, chars));
	const rows = Math.ceil(stats.length / perRow);
	// Each stat row is as tall as its longest label, so nothing overlaps.
	const tops: number[] = [];
	let top = 0;
	for (let r = 0; r < rows; r++) {
		tops.push(top);
		const most = Math.max(
			...labels.slice(r * perRow, (r + 1) * perRow).map((l) => l.length),
		);
		top += 52 + most * 14;
	}
	const svg = stats
		.map((stat, i) => {
			const x = PAD + (i % perRow) * column;
			const y = tops[Math.floor(i / perRow)];
			const lineCount = Math.max(
				...labels
					.slice(
						Math.floor(i / perRow) * perRow,
						(Math.floor(i / perRow) + 1) * perRow,
					)
					.map((l) => l.length),
			);
			const base = y + lineCount * 14;
			const head = labels[i]
				.map((line, n) =>
					label(x, y + 14 + n * 14, line, { size: 11, fill: MUTED }),
				)
				.join("");
			return `${head}${label(x, base + 26, statValue(stat), { size: 22, weight: 600 })}${stat.delta ? label(x, base + 42, stat.delta, { size: 11, fill: ARTIFACT_SERIES_COLORS[0] }) : ""}`;
		})
		.join("");
	return { svg, height: top + 4 };
}

function chartBlock(chart: ArtifactChart): Block {
	const layout = chartLayout(chart, WIDTH - PAD * 2, 160);
	const grid = layout.ticks
		.map(
			(tick) =>
				`<line x1="${layout.plot.left}" x2="${layout.width}" y1="${tick.y}" y2="${tick.y}" stroke="${LINE}"/>${label(layout.plot.left - 6, tick.y + 3, tick.label, { size: 10, fill: MUTED, anchor: "end" })}`,
		)
		.join("");
	const marks =
		chart.type === "bar"
			? layout.bars
					.map(
						(bar) =>
							`<rect x="${bar.x}" y="${bar.y}" width="${bar.width}" height="${bar.height}" rx="2" fill="${ARTIFACT_SERIES_COLORS[bar.series]}"/>`,
					)
					.join("")
			: layout.lines
					.map(
						(line) =>
							`<path d="${line.path}" fill="none" stroke="${ARTIFACT_SERIES_COLORS[line.series]}" stroke-width="2" stroke-linejoin="round"/>`,
					)
					.join("");
	const xs = layout.xLabels
		.map((tick) =>
			label(tick.x, layout.height - 8, clip(tick.label, 8), {
				size: 10,
				fill: MUTED,
				anchor: "middle",
			}),
		)
		.join("");
	const legend =
		chart.series.length > 1
			? chart.series
					.map(
						(series, i) =>
							`<rect x="${PAD + i * 130}" y="172" width="8" height="8" rx="2" fill="${ARTIFACT_SERIES_COLORS[i]}"/>${label(PAD + i * 130 + 14, 180, clip(series.name, 16), { size: 11, fill: MUTED })}`,
					)
					.join("")
			: "";
	return {
		svg: `<g transform="translate(${PAD} 0)">${grid}${marks}${xs}</g>${legend}`,
		height: chart.series.length > 1 ? 192 : 172,
	};
}

function tableBlock(panel: Extract<ArtifactPanel, { type: "table" }>): Block {
	const column = (WIDTH - PAD * 2) / panel.columns.length;
	const chars = Math.max(4, Math.floor((column - 10) / 6.5));
	const rows = panel.rows.slice(0, 40);
	const head = panel.columns.map((name) =>
		paragraph(0, 0, name, chars, { size: 11, fill: MUTED }),
	);
	const headHeight = Math.max(...head.map((h) => h.height));
	let svg = panel.columns
		.map(
			(name, i) =>
				paragraph(PAD + i * column, 14, name, chars, { size: 11, fill: MUTED })
					.svg,
		)
		.join("");
	let y = 14 + headHeight - 6;
	svg += `<line x1="${PAD}" x2="${WIDTH - PAD}" y1="${y}" y2="${y}" stroke="${LINE}"/>`;
	y += 20;
	for (const row of rows) {
		let rowHeight = 0;
		panel.columns.forEach((_, i) => {
			const cell = row[i] ?? null;
			const numeric = typeof cell === "number";
			const block = paragraph(
				numeric ? PAD + (i + 1) * column - 10 : PAD + i * column,
				y,
				cellText(cell),
				chars,
				numeric ? { anchor: "end" } : {},
			);
			svg += block.svg;
			rowHeight = Math.max(rowHeight, block.height);
		});
		y += rowHeight + 8;
	}
	const more = panel.rows.length - rows.length;
	if (more > 0) {
		svg += label(PAD, y, `+${more} more rows`, { size: 11, fill: MUTED });
		y += 22;
	}
	return { svg, height: y };
}

function timelineBlock(
	panel: Extract<ArtifactPanel, { type: "timeline" }>,
): Block {
	const wrapped = panel.events.map((event) =>
		paragraph(PAD + 18, 0, event.label, 68),
	);
	const tops: number[] = [];
	let top = 0;
	for (const w of wrapped) {
		tops.push(top);
		top += Math.max(30, w.height + 10);
	}
	const svg = panel.events
		.map((event, i) => {
			const lines = paragraph(PAD + 18, tops[i] + 12, event.label, 68);
			const y = tops[i];
			const fill =
				event.status === "done"
					? ARTIFACT_SERIES_COLORS[0]
					: event.status === "active"
						? INK
						: "none";
			return `<circle cx="${PAD + 4}" cy="${y + 8}" r="4" fill="${fill}" stroke="${fill === "none" ? MUTED : fill}"/>${lines.svg}${event.at ? label(WIDTH - PAD, y + 12, event.at, { size: 11, fill: MUTED, anchor: "end" }) : ""}`;
		})
		.join("");
	return { svg, height: top };
}

function checklistBlock(
	panel: Extract<ArtifactPanel, { type: "checklist" }>,
): Block {
	const tops: number[] = [];
	let top = 0;
	for (const item of panel.items) {
		tops.push(top);
		top += Math.max(26, paragraph(0, 0, item.text, 78).height + 8);
	}
	const svg = panel.items
		.map((item, i) => {
			const y = tops[i];
			return `<rect x="${PAD}" y="${y}" width="12" height="12" rx="3" fill="${item.done ? ARTIFACT_SERIES_COLORS[0] : "none"}" stroke="${item.done ? ARTIFACT_SERIES_COLORS[0] : MUTED}"/>${item.done ? `<path d="M${PAD + 3} ${y + 6} l2.5 2.5 l4 -5" fill="none" stroke="#fff" stroke-width="1.6"/>` : ""}${paragraph(PAD + 22, y + 11, item.text, 78, { fill: item.done ? MUTED : INK }).svg}`;
		})
		.join("");
	return { svg, height: top };
}

function panelBlock(panel: ArtifactPanel | ArtifactTab): Block {
	switch (panel.type) {
		case "stat":
			return statBlock(panel.stats);
		case "bar":
		case "line":
			return chartBlock(panel);
		case "table":
			return tableBlock(panel);
		case "timeline":
			return timelineBlock(panel);
		case "checklist":
			return checklistBlock(panel);
	}
}

/** The artifact as one standalone SVG (every tab stacked), for Download image. */
export function artifactSvg(artifact: Artifact): string {
	if (artifact.type === "html") return "";
	let y = 0;
	let body = "";
	const place = (block: Block, gap = 16) => {
		body += `<g transform="translate(0 ${y})">${block.svg}</g>`;
		y += block.height + gap;
	};
	const heading = artifact.title || artifactKind(artifact);
	const title = paragraph(PAD, 34, heading, 64, { size: 16, weight: 600 });
	body += title.svg;
	y = 34 + title.height + 4;
	if (artifact.type === "dashboard") {
		if (artifact.stats?.length) place(statBlock(artifact.stats));
		for (const tab of artifact.tabs) {
			place(
				{
					svg: `${label(PAD, 12, tab.name, { size: 12, weight: 600 })}<line x1="${PAD}" x2="${WIDTH - PAD}" y1="20" y2="20" stroke="${LINE}"/>`,
					height: 24,
				},
				8,
			);
			place(panelBlock(tab));
		}
	} else place(panelBlock(artifact));
	const height = Math.ceil(y + 8);
	const summary = esc(clip(heading, 120));
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-label="${summary}" font-family="${FONT}"><title>${summary}</title><rect width="${WIDTH}" height="${height}" rx="12" fill="#141414"/>${body}</svg>`;
}

const tsvCell = (value: string) => value.replace(/[\t\r\n]+/g, " ");

function panelText(panel: ArtifactPanel | ArtifactTab): string[] {
	switch (panel.type) {
		case "stat":
			return panel.stats.map(
				(s) =>
					`${s.label}: ${statValue(s)}${s.delta ? ` (${s.delta})` : ""}${s.note ? ` - ${s.note}` : ""}`,
			);
		case "bar":
		case "line":
			return [
				["", ...panel.series.map((s) => s.name)].map(tsvCell).join("\t"),
				...panel.x.map((x, i) =>
					[x, ...panel.series.map((s) => formatNumber(s.y[i]))]
						.map(tsvCell)
						.join("\t"),
				),
			];
		case "table":
			return [
				panel.columns.map(tsvCell).join("\t"),
				...panel.rows.map((row) =>
					panel.columns
						.map((_, i) => tsvCell(cellText(row[i] ?? null)))
						.join("\t"),
				),
			];
		case "timeline":
			return panel.events.map(
				(e) =>
					`${e.at ? `${e.at} ` : ""}${e.label}${e.detail ? ` - ${e.detail}` : ""}${e.status ? ` [${e.status}]` : ""}`,
			);
		case "checklist":
			return panel.items.map((i) => `${i.done ? "[x]" : "[ ]"} ${i.text}`);
	}
}

/**
 * The artifact as plain text for Copy: a table is tab-separated (it pastes
 * into a spreadsheet or a document as a table), lists are one line per item.
 * The full text, never cut.
 */
export function artifactText(artifact: Artifact): string {
	if (artifact.type === "html") return "";
	const out: string[] = [];
	if (artifact.title) out.push(artifact.title, "");
	if (artifact.type === "dashboard") {
		if (artifact.stats?.length)
			out.push(...panelText({ type: "stat", stats: artifact.stats }), "");
		for (const tab of artifact.tabs) out.push(tab.name, ...panelText(tab), "");
	} else out.push(...panelText(artifact));
	return out.join("\n").trim();
}
