import { Check, Copy, Download } from "lucide-react";
import {
	Component,
	type KeyboardEvent,
	type ReactNode,
	useCallback,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	ARTIFACT_LIMITS,
	type Artifact,
	type ArtifactPanel,
	type ArtifactStat,
	type ArtifactTab,
	artifactKind,
	artifactSvg,
	artifactText,
	cellText,
	clampFrameHeight,
	parseArtifact,
	statValue,
} from "#/domain/artifact";
import {
	parseDelta,
	statusColumns,
	statusTone,
} from "#/domain/artifact-visual";
import { CanvasFrame } from "../canvas/canvas-frame";
import { Chart } from "./artifact-chart";
import { artifactPngBlob, downloadPng } from "./artifact-image";
import "./artifact.css";

/**
 * An artifact block in a reply (src/domain/artifact.ts). Still streaming and
 * not yet valid JSON: a placeholder. Settled and not valid: `fallback` (the
 * source as code). Valid: the card. A card that fails to draw falls back
 * too, so one block never breaks the message around it.
 */
export function ArtifactBlock({
	source,
	streaming,
	fallback,
}: {
	source: string;
	streaming: boolean;
	fallback: ReactNode;
}) {
	const parsed = useMemo(
		() => parseArtifact(source, { streaming }),
		[source, streaming],
	);
	if (parsed.status === "building")
		return (
			<figure
				className="artifact artifact-building"
				aria-busy="true"
				aria-label="Building an artifact"
			>
				<div className="artifact-skeleton" aria-hidden="true">
					<i />
					<i />
					<i />
				</div>
			</figure>
		);
	if (parsed.status === "invalid")
		return (
			<>
				<p className="artifact-invalid">
					This artifact could not be drawn ({parsed.reason}); its source is
					shown below.
				</p>
				{fallback}
			</>
		);
	return (
		<ArtifactBoundary fallback={fallback}>
			<ArtifactCard artifact={parsed.artifact} />
		</ArtifactBoundary>
	);
}

class ArtifactBoundary extends Component<
	{ children: ReactNode; fallback: ReactNode },
	{ failed: boolean }
> {
	state = { failed: false };
	static getDerivedStateFromError() {
		return { failed: true };
	}
	render() {
		return this.state.failed ? this.props.fallback : this.props.children;
	}
}

function ArtifactCard({ artifact }: { artifact: Artifact }) {
	const heading = artifact.title || artifactKind(artifact);
	const [status, setStatus] = useState("");
	const busy = useRef(false);
	const flash = (message: string) => {
		setStatus(message);
		window.setTimeout(() => setStatus(""), 2_500);
	};
	// Copy is text (a table pastes as a table); the picture is a download.
	const copyText = async () => {
		try {
			await navigator.clipboard.writeText(artifactText(artifact));
			flash("Copied text");
		} catch {
			flash("Could not copy");
		}
	};
	const download = async () => {
		if (busy.current || artifact.type === "html") return;
		busy.current = true;
		try {
			downloadPng(await artifactPngBlob(artifactSvg(artifact)), heading);
			flash("Saved image");
		} catch {
			flash("Could not make the image");
		} finally {
			busy.current = false;
		}
	};
	return (
		<figure className="artifact" data-kind={artifact.type}>
			<figcaption className="artifact-head">
				<strong className="artifact-title">{heading}</strong>
				<span className="artifact-kind">{artifactKind(artifact)}</span>
				<span className="artifact-actions">
					{artifact.type !== "html" ? (
						<>
							<button
								type="button"
								aria-label="Copy as text"
								title="Copy as text"
								onClick={() => void copyText()}
							>
								{status === "Copied text" ? (
									<Check size={14} strokeWidth={1.75} />
								) : (
									<Copy size={14} strokeWidth={1.75} />
								)}
							</button>
							<button
								type="button"
								aria-label="Download as image"
								title="Download as image"
								onClick={() => void download()}
							>
								<Download size={14} strokeWidth={1.75} />
							</button>
						</>
					) : null}
				</span>
				<span className="sr-only" role="status" aria-live="polite">
					{status}
				</span>
			</figcaption>
			{artifact.type === "html" ? (
				<HtmlCard
					html={artifact.html}
					title={heading}
					hint={artifact.height ?? ARTIFACT_LIMITS.htmlHeight.fallback}
				/>
			) : artifact.type === "dashboard" ? (
				<Dashboard artifact={artifact} />
			) : (
				<Panel panel={artifact} />
			)}
		</figure>
	);
}

/** Heights measured before, by document, so a re-mounted card does not jump. */
const measured = new Map<string, number>();
function documentKey(html: string) {
	let hash = 2166136261;
	for (let i = 0; i < html.length; i++)
		hash = Math.imul(hash ^ html.charCodeAt(i), 16777619);
	return `${html.length}:${hash >>> 0}`;
}

/**
 * The sandboxed frame of an html artifact. It starts at the model's height
 * hint (or the remembered height of this document), then fits its content:
 * the document reports it (canvas-kit.ts), never beyond the maximum.
 */
function HtmlCard({
	html,
	title,
	hint,
}: {
	html: string;
	title: string;
	hint: number;
}) {
	const key = useMemo(() => documentKey(html), [html]);
	const [height, setHeight] = useState(measured.get(key) ?? hint);
	const onHeight = useCallback(
		(value: number, overflow: boolean) => {
			// A document wider than the frame scrolls sideways; room for that bar.
			const next = clampFrameHeight(value + (overflow ? 16 : 0));
			measured.set(key, next);
			setHeight(next);
		},
		[key],
	);
	return (
		<div className="artifact-frame-box" style={{ height: `${height}px` }}>
			<CanvasFrame
				html={html}
				title={title}
				className="artifact-frame"
				lazy
				inline
				onHeight={onHeight}
			/>
		</div>
	);
}

function Dashboard({
	artifact,
}: {
	artifact: Extract<Artifact, { type: "dashboard" }>;
}) {
	const id = useId();
	const [selected, setSelected] = useState(0);
	const buttons = useRef<(HTMLButtonElement | null)[]>([]);
	const tabs = artifact.tabs;
	const current = tabs[Math.min(selected, tabs.length - 1)];
	const move = (event: KeyboardEvent, index: number) => {
		const next =
			event.key === "ArrowRight"
				? (index + 1) % tabs.length
				: event.key === "ArrowLeft"
					? (index - 1 + tabs.length) % tabs.length
					: event.key === "Home"
						? 0
						: event.key === "End"
							? tabs.length - 1
							: null;
		if (next === null) return;
		event.preventDefault();
		setSelected(next);
		buttons.current[next]?.focus();
	};
	return (
		<>
			{artifact.stats?.length ? <Stats stats={artifact.stats} /> : null}
			{tabs.length > 1 ? (
				<div className="artifact-tabs" role="tablist" aria-label="Views">
					{tabs.map((tab, index) => (
						<button
							// biome-ignore lint/suspicious/noArrayIndexKey: tabs are a fixed list for this render.
							key={index}
							ref={(element) => {
								buttons.current[index] = element;
							}}
							type="button"
							role="tab"
							id={`${id}-tab-${index}`}
							aria-selected={tab === current}
							aria-controls={`${id}-panel`}
							tabIndex={tab === current ? 0 : -1}
							onClick={() => setSelected(index)}
							onKeyDown={(event) => move(event, index)}
						>
							{tab.name || `View ${index + 1}`}
						</button>
					))}
				</div>
			) : null}
			<div
				role="tabpanel"
				id={`${id}-panel`}
				aria-labelledby={
					tabs.length > 1 ? `${id}-tab-${tabs.indexOf(current)}` : undefined
				}
				className="artifact-body"
			>
				<Panel panel={current} title={artifact.title} />
			</div>
		</>
	);
}

function Panel({
	panel,
	title,
}: {
	panel: ArtifactPanel | ArtifactTab;
	title?: string;
}) {
	switch (panel.type) {
		case "stat":
			return <Stats stats={panel.stats} />;
		case "bar":
		case "line":
			return <Chart chart={panel} title={title} />;
		case "table":
			return <Table panel={panel} />;
		case "timeline":
			return (
				<ol className="artifact-timeline artifact-body">
					{panel.events.map((event, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list for this render.
						<li key={index} data-status={event.status ?? "todo"}>
							<time>{event.at ?? ""}</time>
							<span className="artifact-dot" aria-hidden="true" />
							<span className="artifact-event">
								<span>{event.label}</span>
								{event.detail ? <small>{event.detail}</small> : null}
							</span>
							{event.status ? (
								<span className="sr-only"> ({event.status})</span>
							) : null}
						</li>
					))}
				</ol>
			);
		case "checklist":
			return (
				<ul className="artifact-checklist artifact-body">
					{panel.items.map((item, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list for this render.
						<li key={index} data-done={item.done ? "true" : undefined}>
							<input
								type="checkbox"
								checked={Boolean(item.done)}
								disabled
								readOnly
							/>
							<span>{item.text}</span>
						</li>
					))}
				</ul>
			);
	}
}

function Delta({ delta }: { delta: string }) {
	const { tone, text } = parseDelta(delta);
	return (
		<small className="artifact-delta" data-tone={tone}>
			{tone === "flat" ? null : (
				<svg
					viewBox="0 0 10 10"
					width="9"
					height="9"
					aria-hidden="true"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.6"
					strokeLinecap="round"
					strokeLinejoin="round"
				>
					{tone === "up" ? (
						<path d="M5 8.5V1.5M2 4.5l3-3 3 3" />
					) : (
						<path d="M5 1.5v7M2 5.5l3 3 3-3" />
					)}
				</svg>
			)}
			{text}
			<span className="sr-only">
				{tone === "up" ? " (up)" : tone === "down" ? " (down)" : ""}
			</span>
		</small>
	);
}

function Stats({ stats }: { stats: readonly ArtifactStat[] }) {
	return (
		<dl className="artifact-stats">
			{stats.map((stat, index) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list for this render.
				<div key={index}>
					<dt>{stat.label}</dt>
					<dd className="artifact-fig">{statValue(stat)}</dd>
					{stat.delta ? (
						<dd className="artifact-delta-cell">
							<Delta delta={stat.delta} />
						</dd>
					) : null}
					{stat.note ? <dd className="artifact-note">{stat.note}</dd> : null}
				</div>
			))}
		</dl>
	);
}

const LONG_CELL = 70;

function CellValue({
	cell,
	status,
}: {
	cell: string | number | null;
	status: boolean;
}) {
	const value = cellText(cell);
	const tone = status ? statusTone(value) : null;
	if (tone)
		return (
			<span className="artifact-pill" data-tone={tone}>
				{value}
			</span>
		);
	if (typeof cell === "string" && cell.length > LONG_CELL)
		return (
			<span className="artifact-clamp" title={cell}>
				{cell}
			</span>
		);
	return <>{value}</>;
}

function Table({
	panel,
}: {
	panel: Extract<ArtifactPanel, { type: "table" }>;
}) {
	// A column of numbers lines up on the right, header included.
	const status = statusColumns(panel.columns, panel.rows);
	const numeric = panel.columns.map(
		(_, c) =>
			panel.rows.length > 0 &&
			panel.rows.every((row) => typeof row[c] === "number" || row[c] == null),
	);
	return (
		<section
			className="artifact-scroll artifact-body"
			aria-label="Table, scrollable"
			// biome-ignore lint/a11y/noNoninteractiveTabindex: a wide table scrolls, so the keyboard must reach it.
			tabIndex={0}
		>
			<table className="artifact-table">
				<thead>
					<tr>
						{panel.columns.map((column, index) => (
							<th
								// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list for this render.
								key={index}
								scope="col"
								data-number={numeric[index] || undefined}
								data-status={status[index] || undefined}
							>
								{column}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{panel.rows.map((row, r) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list for this render.
						<tr key={r}>
							{row.map((cell, c) => (
								<td
									// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list for this render.
									key={c}
									data-label={panel.columns[c]}
									data-number={typeof cell === "number" || undefined}
									data-status={status[c] || undefined}
								>
									<CellValue cell={cell} status={Boolean(status[c])} />
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
			{panel.rows.length >= ARTIFACT_LIMITS.rows ? (
				<p className="artifact-note">
					Showing the first {ARTIFACT_LIMITS.rows} rows.
				</p>
			) : null}
		</section>
	);
}
