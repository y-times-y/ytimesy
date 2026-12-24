import type { ModelMessage } from "ai";
import { applyApiProgress } from "./api-progress";
import type { SessionItem } from "./session-item";

/** What the model reads after its own cut answer, before the message that cut it. */
export const CUT_ANSWER_NOTE =
	"Your answer above was cut off there because a new message arrived while you were writing it. The person has read it up to that point; do not repeat it.";

/**
 * A model call dropped for a message sent meanwhile: what it had written stays
 * in the thread where it stood, no longer streaming (as a Stop leaves it), and
 * the model gets it too, with a note, so it knows how far it came. A call that
 * had written nothing to read (only thinking, or nothing) leaves nothing.
 * `ids` are the ids of what the dropped call put in the items.
 */
export function keepCutAnswer(
	items: readonly SessionItem[],
	turnId: string,
	ids: readonly string[],
): { items: SessionItem[]; messages: ModelMessage[] } {
	const cut = new Set(ids.map((id) => `${turnId}:${id}`));
	const text = items
		.flatMap((item) =>
			item.kind === "agentMessage" && cut.has(item.id) && item.text.trim()
				? [item.text.trimEnd()]
				: [],
		)
		.join("\n\n");
	if (!text)
		return {
			items: applyApiProgress(items, turnId, { type: "retract", ids }),
			messages: [],
		};
	return {
		items: items.flatMap((item): SessionItem[] => {
			if (!cut.has(item.id)) return [item];
			if (item.kind === "agentMessage")
				return item.text.trim() ? [{ ...item, streaming: false }] : [];
			if (item.kind === "reasoning" && item.durationSeconds == null)
				return [{ ...item, durationSeconds: 0 }];
			return [item];
		}),
		messages: [
			{ role: "assistant", content: text },
			{ role: "user", content: CUT_ANSWER_NOTE },
		],
	};
}
