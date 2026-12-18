import type { CSSProperties } from "react";
import { BrandMark } from "./brand-mark";

/**
 * The ytimesy logo: the Y mark, the word "times", the Y mark, so the logo
 * reads the way the name is said, "Y times Y". Where there is room for only
 * one symbol (favicon, small icons), use the single mark instead.
 * The marks and "times" take their colour from --app-mark-1 … --app-mark-5
 * and --app-mark-ink (app-tokens.css).
 */
export function Wordmark({ size = 28 }: { size?: number }) {
	const style = { "--wm": `${size}px` } as CSSProperties;
	return (
		<span className="wordmark" style={style}>
			<BrandMark size={size} />
			<span className="wordmark-times">times</span>
			<BrandMark size={size} />
		</span>
	);
}
