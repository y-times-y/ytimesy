import { Y_SQUARED_EMPTY_TEXT } from "#/domain/y-squared";
import { YSquaredMark } from "./y-squared-mark";

/** An empty Y² chat: what it is for. */
export function YSquaredEmptyState({
	welcome,
}: {
	/** The chat's stored welcome message, when it is the chat's only item: shown as the block's text. */
	welcome?: string;
}) {
	return (
		<div className="y-squared-empty">
			<YSquaredMark size={40} live />
			<p className="y-squared-empty-text">{welcome ?? Y_SQUARED_EMPTY_TEXT}</p>
		</div>
	);
}
