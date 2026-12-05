import { useEffect } from "react";
import {
	RAIN_LAYOUT_WEB,
	type RainLayout,
	rainColumns,
	rainSegments,
} from "./binary-pattern";
import "./binary-design.css";

function build(layout: RainLayout) {
	return rainColumns(layout).map((column) => ({
		column,
		segments: rainSegments(column),
	}));
}
type Built = ReturnType<typeof build>;

const BUILT = new Map<RainLayout, Built>();
function built(layout: RainLayout): Built {
	let found = BUILT.get(layout);
	if (!found) {
		found = build(layout);
		BUILT.set(layout, found);
	}
	return found;
}

/** Pause every binary animation while the window is hidden (an event, no timer). */
function usePauseWhenHidden() {
	useEffect(() => {
		const root = document.documentElement;
		const sync = () =>
			root.toggleAttribute("data-binary-paused", document.hidden);
		sync();
		document.addEventListener("visibilitychange", sync);
		return () => {
			document.removeEventListener("visibilitychange", sync);
			root.removeAttribute("data-binary-paused");
		};
	}, []);
}

function Column({ column, segments }: Built[number]) {
	const own = column.layer < 0;
	return (
		<pre
			className="binary-rain-col"
			data-tint={column.tint}
			data-reverse={own && column.reverse ? "" : undefined}
			style={
				own
					? {
							left: `${column.left}%`,
							animationDuration: `${column.seconds}s`,
							animationDelay: `${column.delay}s`,
						}
					: { left: `${column.left}%` }
			}
		>
			{segments.map((segment, index) =>
				segment.mark ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: a fixed, never reordered list
					<i key={index} data-mark={segment.mark}>
						{segment.text}
					</i>
				) : (
					// biome-ignore lint/suspicious/noArrayIndexKey: a fixed, never reordered list
					<span key={index}>{segment.text}</span>
				),
			)}
		</pre>
	);
}

export function BinaryRainView({
	layout = RAIN_LAYOUT_WEB,
}: {
	layout?: RainLayout;
}) {
	usePauseWhenHidden();
	const columns = built(layout);
	return (
		<div className="binary-rain" aria-hidden="true">
			{layout.layers === 0
				? columns.map((item) => <Column key={item.column.left} {...item} />)
				: Array.from({ length: layout.layers }, (_, layer) => {
						const mine = columns.filter((item) => item.column.layer === layer);
						const first = mine[0]?.column;
						return (
							<div
								// biome-ignore lint/suspicious/noArrayIndexKey: a fixed, never reordered list
								key={layer}
								className="binary-rain-layer"
								data-reverse={layer % 2 === 1 ? "" : undefined}
								style={{
									animationDuration: `${first?.seconds ?? 0}s`,
									animationDelay: `${first?.delay ?? 0}s`,
								}}
							>
								{mine.map((item) => (
									<Column key={item.column.left} {...item} />
								))}
							</div>
						);
					})}
		</div>
	);
}
