import { memo, useCallback, useEffect, useRef, useState } from "react";
import { clampRenderHeight } from "#/domain/html-render";
import type { CanvasItem } from "#/domain/session-item";
import { useWholeItem } from "../sessions/whole-item";
import { CanvasFrame } from "./canvas-frame";
import { hostCanvasTheme } from "./canvas-theme";
import "./canvas.css";

/**
 * A page the agent showed inline (html-render.ts): the sandboxed frame in
 * the message, at the height the preview measured, so nothing moves when it
 * loads. The page is read whole once the card nears the screen (a page read
 * leaves it out), and the frame then fits its content from there.
 */
export function InlineHtmlCard({ item }: { item: CanvasItem }) {
	const box = useRef<HTMLDivElement>(null);
	const [near, setNear] = useState(false);
	useEffect(() => {
		const element = box.current;
		if (near || !element) return;
		if (typeof IntersectionObserver === "undefined") {
			setNear(true);
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					setNear(true);
					observer.disconnect();
				}
			},
			{ rootMargin: "600px" },
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, [near]);
	const whole = useWholeItem(item, near);
	const html = whole.html;
	const stored = clampRenderHeight(item.inline?.height ?? 0);
	const [height, setHeight] = useState(stored);
	const onHeight = useCallback((value: number, overflow: boolean) => {
		// A page wider than the frame scrolls sideways: room for that bar.
		setHeight(clampRenderHeight(value + (overflow ? 16 : 0)));
	}, []);
	return (
		<figure
			ref={box}
			className="inline-html"
			data-inline-html={item.id}
			data-state={html === null ? "loading" : "ready"}
			style={{ height: `${height}px` }}
			aria-label={item.title}
		>
			{html === null || !near ? null : (
				<CanvasFrame
					initialTheme={hostCanvasTheme()}
					html={html}
					title={item.title}
					className="inline-html-frame"
					lazy
					inline
					onHeight={onHeight}
				/>
			)}
		</figure>
	);
}

export const MemoInlineHtmlCard = memo(InlineHtmlCard);
