/**
 * The static self-check of a canvas document, returned to the agent by the
 * canvas tool so it can fix the page and show it again: a document that is
 * not HTML, scripts that do not parse, markup left open, things that would
 * need the network or a file (the offline policy blocks them, so they would
 * show broken), and chart data the kit cannot read.
 *
 * It does not render the page. A hidden render in the app's own frame was
 * considered and left out: the tool runs where no frame exists (the harness
 * on a computer or a box), so a render would need a round trip into the
 * window for every call. A script that only fails when it runs is not found
 * here. Never throws; an empty list means nothing was found.
 */

/** The most problems one check reports. */
export const CANVAS_PROBLEMS_LIMIT = 6;

const REMOTE_URL = /^(?:https?:)?\/\//i;
const LOADABLE_URL = /^(?:data:|blob:|#|about:blank)/i;

const SOURCE_ELEMENT =
	/<(script|img|iframe|link|source|video|audio|embed|object|input)\b[^>]*?\b(?:src|href|data)\s*=\s*["']?([^"'\s>]+)/gi;
const NETWORK_CALL =
	/\b(?:fetch\s*\(|new\s+XMLHttpRequest|new\s+WebSocket|new\s+EventSource|navigator\.sendBeacon)/;
const SCRIPT_ELEMENT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const CHART_ATTRIBUTE = /\bdata-yt-chart\s*=\s*(?:'([^']*)'|"([^"]*)")/gi;

function unclosed(text: string, tag: string) {
	const opened = (text.match(new RegExp(`<${tag}[\\s>]`, "gi")) ?? []).length;
	const closed = (text.match(new RegExp(`</${tag}\\s*>`, "gi")) ?? []).length;
	return opened > closed;
}

export function canvasProblems(html: string): string[] {
	const problems: string[] = [];
	const add = (line: string) => {
		if (problems.length < CANVAS_PROBLEMS_LIMIT && !problems.includes(line))
			problems.push(line);
	};
	const text = html.trim();
	if (!/<[a-z!][^>]*>/i.test(text))
		return ["The document has no HTML tags: pass a complete HTML document."];
	if (text.startsWith("```"))
		add("The document starts with a Markdown code fence; pass the HTML only.");
	for (const tag of ["script", "style", "svg", "table"])
		if (unclosed(text, tag)) add(`A <${tag}> is never closed.`);

	for (const match of text.matchAll(SOURCE_ELEMENT)) {
		const tag = (match[1] ?? "").toLowerCase();
		const url = match[2] ?? "";
		const stylesheetOrIcon = /rel\s*=\s*["']?(?:stylesheet|preload|icon)/i;
		if (tag === "link" && !stylesheetOrIcon.test(match[0])) continue;
		if (LOADABLE_URL.test(url)) continue;
		add(
			REMOTE_URL.test(url)
				? `<${tag}> loads ${url.slice(0, 80)}: a canvas is offline, so inline it (a data: URI or inline SVG).`
				: `<${tag}> points at ${url.slice(0, 80)}, which cannot load: inline it (a data: URI or inline SVG).`,
		);
	}
	if (/@import\s+(?:url\()?["']?(?:https?:)?\/\//i.test(text))
		add("@import of a remote stylesheet cannot load; inline the CSS.");
	if (/url\(\s*["']?(?:https?:)?\/\/[^)]+\)/i.test(text))
		add("A CSS url() points at the network; use a data: URI or inline SVG.");
	if (NETWORK_CALL.test(text))
		add(
			"The page makes network requests (fetch, XHR, WebSocket); they are blocked. Put the data in the page.",
		);

	let index = 0;
	for (const match of text.matchAll(SCRIPT_ELEMENT)) {
		index++;
		const attributes = match[1] ?? "";
		const body = match[2] ?? "";
		if (/\bsrc\s*=/i.test(attributes) || !body.trim()) continue;
		const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attributes)?.[1] ?? "";
		if (
			type &&
			!/^(?:text|application)\/(?:javascript|ecmascript)$/i.test(type)
		)
			continue;
		try {
			// Parsed, never called. A runtime that forbids it (an edge Worker)
			// throws EvalError, which says nothing about the script.
			new Function(body);
		} catch (error) {
			if (error instanceof SyntaxError)
				add(
					`Script ${index} has a syntax error: ${error.message.slice(0, 120)}.`,
				);
		}
	}

	for (const match of text.matchAll(CHART_ATTRIBUTE)) {
		const raw = (match[1] ?? match[2] ?? "")
			.replaceAll("&quot;", '"')
			.replaceAll("&#39;", "'");
		try {
			const spec = JSON.parse(raw) as { series?: unknown; y?: unknown };
			if (!Array.isArray(spec.series) && !Array.isArray(spec.y))
				add('A data-yt-chart needs "series" (a list of {name, y}) or "y".');
		} catch {
			add("A data-yt-chart value is not valid JSON.");
		}
	}
	return problems;
}
