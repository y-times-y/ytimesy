import type { IssueRow } from "./diagnostics-store";

/**
 * The owner's issue list and per-issue page: plain server-rendered HTML from
 * the Worker, so nothing here is in the app's first-load bundle. Every value
 * is escaped; the response carries a CSP that allows no script.
 */
const escape = (value: unknown) =>
	String(value)
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");

const when = (ms: number) => new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";

const STYLE = `body{font:14px/1.5 ui-sans-serif,system-ui,sans-serif;margin:24px;color:#111;background:#fff}
@media (prefers-color-scheme:dark){body{color:#eee;background:#111}a{color:#8ab4ff}}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:6px 10px;border-bottom:1px solid #8884;vertical-align:top}
code,pre{font:12px ui-monospace,monospace}pre{white-space:pre-wrap;word-break:break-all}
.muted{opacity:.65}`;

const page = (title: string, body: string) =>
	`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escape(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`;

export function renderIssuesPage(
	issues: readonly IssueRow[],
	totals: { installs: number; active_week: number; minidumps: number },
	now: number,
) {
	const rows = issues
		.map(
			(issue) =>
				`<tr><td><a href="/api/diagnostics/admin/${escape(issue.fingerprint)}"><code>${escape(issue.fingerprint.slice(0, 10))}</code></a></td><td>${escape(issue.surface)}</td><td>${escape(issue.type)}</td><td>${escape(issue.error_class)}<br><span class="muted"><code>${escape(issue.top_frame)}</code></span></td><td>${escape(issue.count)}</td><td>${escape(when(issue.first_seen))}</td><td>${escape(when(issue.last_seen))}</td><td>${escape(issue.last_version)}</td><td>${escape(issue.last_os)}</td></tr>`,
		)
		.join("");
	return page(
		"Diagnostics issues",
		`<h1>Diagnostics</h1><p class="muted">${escape(totals.installs)} installs seen, ${escape(totals.active_week)} active in the last 7 days, ${escape(totals.minidumps)} minidumps stored (30 days). Now ${escape(when(now))}.</p>
<table><thead><tr><th>Issue</th><th>Surface</th><th>Type</th><th>Error</th><th>Count</th><th>First seen</th><th>Last seen</th><th>Version</th><th>OS</th></tr></thead><tbody>${rows || '<tr><td colspan="9" class="muted">No issues yet.</td></tr>'}</tbody></table>`,
	);
}

export function renderIssuePage(
	issue: IssueRow & { sample: string },
	daily: readonly { day: string; version: string; count: number }[],
	frames: readonly { frame: string; original: string | null }[],
) {
	const counts = daily
		.map((row) => `<tr><td>${escape(row.day)}</td><td>${escape(row.version)}</td><td>${escape(row.count)}</td></tr>`)
		.join("");
	const stack = frames
		.map((entry) => `${escape(entry.frame)}${entry.original ? `  ->  ${escape(entry.original)}` : ""}`)
		.join("\n");
	return page(
		`Issue ${issue.fingerprint.slice(0, 10)}`,
		`<p><a href="/api/diagnostics/admin">All issues</a></p><h1>${escape(issue.error_class)} <span class="muted">${escape(issue.surface)} / ${escape(issue.type)}</span></h1>
<p>Fingerprint <code>${escape(issue.fingerprint)}</code>. ${escape(issue.count)} events. First seen ${escape(when(issue.first_seen))}, last seen ${escape(when(issue.last_seen))}, last version ${escape(issue.last_version)}, last OS ${escape(issue.last_os)}.</p>
<h2>Own frames</h2><pre>${stack || "No frames (a native crash or a process exit)."}</pre>
<p class="muted">${frames.some((entry) => entry.original) ? "Original positions come from the uploaded source map." : "No source map uploaded for this build (sourcemaps/&lt;version&gt;/&lt;file&gt;.map in the diagnostics bucket)."}</p>
<h2>Per day and version</h2><table><thead><tr><th>Day</th><th>Version</th><th>Count</th></tr></thead><tbody>${counts}</tbody></table>
<h2>Last event (as stored)</h2><pre>${escape(issue.sample)}</pre>`,
	);
}
