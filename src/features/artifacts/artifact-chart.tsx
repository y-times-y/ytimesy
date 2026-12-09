import {
	type KeyboardEvent,
	type PointerEvent,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	ARTIFACT_SERIES_COLORS,
	type ArtifactChart,
	chartLayout,
	formatNumber,
} from "#/domain/artifact";
import { labelledPoints, valueFormat } from "#/domain/artifact-visual";

/** Fixed height: the card never changes height when the chart is laid out (width only). */
const HEIGHT = 200;
const FIRST_WIDTH = 560;

const useLayoutEffectSafe =
	typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The width of an element in pixels, kept current; `first` until it is measured. */
function useWidth(first: number) {
	const ref = useRef<HTMLDivElement | null>(null);
	const [width, setWidth] = useState(first);
	useLayoutEffectSafe(() => {
		const node = ref.current;
		if (!node) return;
		const read = () => {
			const next = Math.round(node.clientWidth);
			if (next >= 160) setWidth(next);
		};
		read();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(read);
		observer.observe(node);
		return () => observer.disconnect();
	}, []);
	return [ref, width] as const;
}

/** A bar with rounded top corners and a flat base. */
function barPath(x: number, y: number, w: number, h: number) {
	const r = Math.min(4, w / 2, h);
	return `M${x} ${y + h}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h}Z`;
}

export function Chart({
	chart,
	title,
}: {
	chart: ArtifactChart;
	title?: string;
}) {
	const [host, width] = useWidth(FIRST_WIDTH);
	const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
	const layout = chartLayout(chart, width, HEIGHT);
	const [active, setActive] = useState<number | null>(null);
	const formats = chart.series.map((s) => valueFormat(s.name, title ?? ""));
	const bottom = layout.plot.top + layout.plot.height;
	const summary =
		`${chart.type === "bar" ? "Bar" : "Line"} chart: ${chart.series
			.map(
				(series) =>
					`${series.name}: ${chart.x.map((x, i) => `${x} ${formatNumber(series.y[i])}`).join(", ")}`,
			)
			.join("; ")}`.slice(0, 400);

	const at = (event: PointerEvent<HTMLDivElement>) => {
		const rect = event.currentTarget.getBoundingClientRect();
		const x = event.clientX - rect.left;
		if (x < layout.plot.left - 8) return setActive(null);
		const index = Math.floor((x - layout.plot.left) / layout.step);
		setActive(Math.max(0, Math.min(chart.x.length - 1, index)));
	};
	const key = (event: KeyboardEvent<HTMLDivElement>) => {
		const last = chart.x.length - 1;
		const next =
			event.key === "ArrowRight"
				? Math.min(last, (active ?? -1) + 1)
				: event.key === "ArrowLeft"
					? Math.max(0, (active ?? 1) - 1)
					: event.key === "Home"
						? 0
						: event.key === "End"
							? last
							: event.key === "Escape"
								? null
								: undefined;
		if (next === undefined) return;
		event.preventDefault();
		setActive(next);
	};
	const peakIndex = (series: number) =>
		chart.series[series].y.reduce(
			(best, v, i, all) => (v > all[best] ? i : best),
			0,
		);

	const tipX =
		active === null
			? 0
			: Math.min(Math.max(layout.centers[active], 76), width - 76);

	return (
		<div className="artifact-body artifact-chart-body">
			{/* biome-ignore lint/a11y/useSemanticElements: a chart is not a form group; the focus lets the keyboard read values. */}
			<div
				ref={host}
				className="artifact-plot"
				role="group"
				aria-label={`${summary.split(":")[0]}. Arrow keys read each value.`}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard reads the values of a chart.
				tabIndex={0}
				onPointerMove={at}
				onPointerDown={at}
				onPointerLeave={() => setActive(null)}
				onFocus={(event) => {
					if (event.target === event.currentTarget && active === null)
						setActive(
							chart.type === "line" ? chart.x.length - 1 : peakIndex(0),
						);
				}}
				onBlur={() => setActive(null)}
				onKeyDown={key}
				data-active={active === null ? undefined : ""}
			>
				<svg
					className="artifact-chart"
					width={width}
					height={HEIGHT}
					viewBox={`0 0 ${width} ${HEIGHT}`}
					role="img"
					aria-label={summary}
				>
					<defs>
						{ARTIFACT_SERIES_COLORS.map((color, i) => (
							<linearGradient
								key={color}
								id={`${uid}g${i}`}
								x1="0"
								x2="0"
								y1="0"
								y2="1"
							>
								<stop
									offset="0"
									stopColor={color}
									stopOpacity={chart.type === "bar" ? 1 : 0.28}
								/>
								<stop
									offset="1"
									stopColor={color}
									stopOpacity={chart.type === "bar" ? 0.55 : 0}
								/>
							</linearGradient>
						))}
					</defs>
					{layout.ticks.map((tick, i) => (
						<g key={tick.y}>
							<line
								x1={layout.plot.left}
								x2={width}
								y1={tick.y}
								y2={tick.y}
								className="artifact-grid"
								data-base={i === 0 ? "" : undefined}
							/>
							<text
								x={layout.plot.left - 8}
								y={tick.y + 3.5}
								textAnchor="end"
								className="artifact-axis"
							>
								{formats[0].short(tick.value)}
							</text>
						</g>
					))}
					{active === null ? null : (
						<line
							className="artifact-guide"
							x1={layout.centers[active]}
							x2={layout.centers[active]}
							y1={layout.plot.top - 4}
							y2={bottom}
						/>
					)}
					{layout.bars.map((bar) => (
						<path
							key={`${bar.series}:${bar.index}`}
							className="artifact-mark"
							data-active={bar.index === active ? "" : undefined}
							d={barPath(bar.x, bar.y, bar.width, bar.height)}
							fill={`url(#${uid}g${bar.series})`}
						/>
					))}
					{layout.lines.map((line) => {
						const color = ARTIFACT_SERIES_COLORS[line.series];
						const marks = labelledPoints(
							"line",
							chart.series[line.series].y,
							chart.series.length,
						);
						const first = line.points[0];
						const last = line.points[line.points.length - 1];
						return (
							<g key={line.series}>
								{chart.series.length === 1 && first && last ? (
									<path
										d={`${line.path} L${last[0]} ${bottom} L${first[0]} ${bottom} Z`}
										fill={`url(#${uid}g${line.series})`}
									/>
								) : null}
								<path
									d={line.path}
									fill="none"
									stroke={color}
									strokeWidth={2}
									strokeLinejoin="round"
									strokeLinecap="round"
								/>
								{line.points.map(([x, y], i) =>
									marks.has(i) || i === active ? (
										<circle
											key={x}
											cx={x}
											cy={y}
											r={i === active ? 4.5 : 3.5}
											fill="var(--surface, #141414)"
											stroke={color}
											strokeWidth={2}
										/>
									) : null,
								)}
							</g>
						);
					})}
					{/* Value labels: the few that matter (see labelledPoints). */}
					{chart.series.map((series, s) => {
						const marks = labelledPoints(
							chart.type,
							series.y,
							chart.series.length,
						);
						if (chart.type === "line" && chart.series.length > 3) return null;
						return series.y.map((value, i) => {
							if (!marks.has(i) || active !== null) return null;
							const slot = layout.centers[i];
							const line = layout.lines.find((l) => l.series === s);
							const bar = layout.bars.find(
								(b) => b.series === s && b.index === i,
							);
							const y =
								chart.type === "line"
									? (line?.points[i]?.[1] ?? 0) - 10
									: (bar?.y ?? 0) - 6;
							const x =
								chart.type === "line"
									? Math.min(Math.max(slot, layout.plot.left + 14), width - 16)
									: bar
										? bar.x + bar.width / 2
										: slot;
							return (
								<text
									// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list for this render.
									key={`${s}:${i}`}
									x={x}
									y={y}
									textAnchor="middle"
									className="artifact-value"
								>
									{formats[s].short(value)}
								</text>
							);
						});
					})}
					{layout.xLabels.map((tick) => (
						<text
							key={tick.x}
							x={tick.x}
							y={HEIGHT - 8}
							textAnchor="middle"
							className="artifact-axis"
						>
							{tick.label.length > 10
								? `${tick.label.slice(0, 9)}…`
								: tick.label}
						</text>
					))}
				</svg>
				{active === null ? null : (
					<div
						className="artifact-tip"
						style={{ left: tipX, top: layout.plot.top - 6 }}
						aria-hidden="true"
					>
						<b>{chart.x[active]}</b>
						{chart.series.map((series, s) => (
							<span key={series.name + String(s)}>
								<i style={{ background: ARTIFACT_SERIES_COLORS[s] }} />
								{chart.series.length > 1 ? <em>{series.name}</em> : null}
								<strong>{formats[s].exact(series.y[active])}</strong>
							</span>
						))}
					</div>
				)}
			</div>
			{chart.series.length > 1 ? (
				<ul className="artifact-legend">
					{chart.series.map((series, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list for this render.
						<li key={index}>
							<i style={{ background: ARTIFACT_SERIES_COLORS[index] }} />
							{series.name}
						</li>
					))}
				</ul>
			) : null}
			<table className="sr-only">
				<caption>{summary.split(":")[0]} data</caption>
				<thead>
					<tr>
						<th scope="col">Label</th>
						{chart.series.map((series, index) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list for this render.
							<th key={index} scope="col">
								{series.name}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{chart.x.map((x, row) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list for this render.
						<tr key={row}>
							<th scope="row">{x}</th>
							{chart.series.map((series, index) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list for this render.
								<td key={index}>{formatNumber(series.y[row])}</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
