import { isPersonsMessage } from "./child-task-activity";
import type { SessionItem } from "./session-item";
import { askedQuestions, type UserQuestion } from "./user-question";
import type { ThreadModel } from "./y-squared-models";

/**
 * "Ask before using a paid key" when an agent picks the model itself, for its
 * own turns or for a helper. The question is the ordinary question card, but
 * its words are ytimesy's and the card carries the model it is about
 * (`paidModel`), which no tool input can set. The yes is read back from the
 * chat's stored items: that card, answered with its own yes by a message the
 * person sent. What the agent says about it counts for nothing.
 */

export type PaidModel = { readonly id: string; readonly label: string };

export const PAID_MODEL_NO = "No, stay on my plans";
const YES_LIMIT = 60;

/** The yes names the model, so a click on one model's card can never answer another's. */
export function paidModelYes(model: Pick<ThreadModel, "label" | "route">) {
	const lead = "Yes, use ";
	const name = `${model.label} (${model.route})`;
	const room = YES_LIMIT - lead.length;
	return `${lead}${name.length > room ? `${name.slice(0, 20)}…${name.slice(21 - room)}` : name}`;
}

/** What the tool returns to ask: the card's question, and the model it is about. */
export function paidModelQuestion(
	model: Pick<ThreadModel, "id" | "label" | "route" | "billing">,
	/** Set when it is another thread's model: that thread's title. */
	thread?: string,
): {
	readonly questions: readonly UserQuestion[];
	readonly paidModel: PaidModel;
} {
	return {
		questions: [
			{
				header: "Paid model",
				question: `${
					thread === undefined
						? `Can this chat use ${model.label.slice(0, 120)}? It`
						: `Can this chat message "${thread
								.replace(/["\s]+/g, " ")
								.trim()
								.slice(
									0,
									60,
								)}"? That thread runs on ${model.label.slice(0, 120)}, which`
				} ${model.billing === "key" ? "is" : "may be"} billed to an API key (${model.route.slice(0, 80)}), not to a plan.`,
				options: [
					{
						label: paidModelYes(model),
						description: "This model, in this chat",
					},
					{ label: PAID_MODEL_NO },
				],
			},
		],
		paidModel: { id: model.id, label: model.label },
	};
}

/** The question a tool asked about a paid model, as its card; null for any other result. */
export function askedPaidModel(output: unknown, failed: boolean | undefined) {
	const questions = askedQuestions(output, failed);
	const paid = (output as { paidModel?: Partial<PaidModel> } | null)?.paidModel;
	return questions &&
		typeof paid?.id === "string" &&
		typeof paid.label === "string"
		? { questions, paidModel: { id: paid.id, label: paid.label } }
		: null;
}

/**
 * - `none`: not asked, or the person has written since (it may be asked again)
 * - `open`: its card waits for an answer
 * - `no`: answered with anything but the card's yes, and nothing written since
 */
export type PaidModelApproval = "none" | "open" | "yes" | "no";

export function lastIndexWhere<T>(
	list: readonly T[],
	match: (item: T) => unknown,
) {
	let at = list.length - 1;
	while (at >= 0 && !match(list[at] as T)) at--;
	return at;
}

type PaidCard = Extract<SessionItem, { kind: "userQuestion" }> & {
	readonly paidModel: PaidModel;
};

const isPaidCard = (item: SessionItem): item is PaidCard =>
	item.kind === "userQuestion" && item.paidModel !== undefined;

function cardState(items: readonly SessionItem[], at: number) {
	const card = items[at] as PaidCard;
	const [question] = card.questions;
	const prefix = `${question?.header ?? question?.question}: `;
	const later = items.slice(at + 1);
	const newerCard = later.findIndex((item) => item.kind === "userQuestion");
	const answerable = newerCard < 0 ? later : later.slice(0, newerCard);
	const reply = answerable.findIndex(
		(item) =>
			isPersonsMessage(item) &&
			(item as { text: string }).text.startsWith(prefix),
	);
	const replied = answerable[reply];
	if (replied?.kind !== "userMessage")
		return later.some(isPersonsMessage) ? "none" : "open";
	if (replied.text === `${prefix}${question?.options[0]?.label}`) return "yes";
	return later.slice(reply + 1).some(isPersonsMessage) ? "none" : "no";
}

/** Where the person stands on this one model, from the chat's stored items. */
export function paidModelApproval(
	items: readonly SessionItem[],
	modelId: string,
): PaidModelApproval {
	const at = lastIndexWhere(
		items,
		(item) => isPaidCard(item) && item.paidModel.id === modelId,
	);
	return at < 0 ? "none" : cardState(items, at);
}

/** Whether any paid model's card still waits: one question at a time. */
export function paidModelCardOpen(items: readonly SessionItem[]) {
	const at = lastIndexWhere(items, isPaidCard);
	return at >= 0 && cardState(items, at) === "open";
}

export type PaidModelVerdict =
	| { readonly kind: "allowed" }
	| { readonly kind: "ask" }
	| { readonly kind: "refused"; readonly error: string };

/** Whether an agent may use a model that bills an API key, or has to ask, or may not. */
export function paidModelVerdict(input: {
	readonly model: ThreadModel;
	/** The chat the person reads, whatever helper asks. */
	readonly items: readonly SessionItem[];
	/** Only the chat's main agent has a person to ask. */
	readonly canAsk: boolean;
}): PaidModelVerdict {
	const { model, items, canAsk } = input;
	const approval = paidModelApproval(items, model.id);
	if (approval === "yes") return { kind: "allowed" };
	const refused = (why: string): PaidModelVerdict => ({
		kind: "refused",
		error: `${model.label} is billed to an API key, and ${why} Models on a subscription need no question.`,
	});
	if (approval === "no") return refused("the person said no.");
	if (!canAsk)
		return refused(
			"the person has not agreed to it in this chat. Only the chat's main agent can ask them, so say so in your report if it matters.",
		);
	if (approval === "open" || paidModelCardOpen(items))
		return refused(
			"a question about a paid model already has a card they have not answered.",
		);
	return { kind: "ask" };
}
