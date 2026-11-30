import { Check, MessageCircleQuestion } from "lucide-react";
import { useEffect, useState } from "react";
import type { UserQuestionItem } from "#/domain/session-item";
import {
	USER_QUESTION_LIMITS,
	userQuestionAnswerText,
} from "#/domain/user-question";

/** How long the card waits for its own answer to show before it can be sent again. */
const ANSWER_SENDING_MS = 4_000;

/**
 * The choices typed or picked in a card, kept by its item id, so a card the
 * list re-mounts (a re-sorted or virtualized row, a transcript replaced by
 * the server's) comes back as the person left it. Bounded.
 */
const drafts = new Map<string, { chosen: string[][]; other: string[] }>();
const DRAFT_LIMIT = 40;
function rememberDraft(
	id: string,
	draft: { chosen: string[][]; other: string[] },
) {
	drafts.delete(id);
	drafts.set(id, draft);
	if (drafts.size > DRAFT_LIMIT)
		drafts.delete(drafts.keys().next().value as string);
}

export type UserQuestionActions = {
	/** Kept for callers; the card no longer locks on another message in flight. */
	readonly disabled?: boolean;
	/** The agent is working: the answer is sent, and waits behind its turn. */
	readonly working?: boolean;
	/** Sends the answer as the user's next message. */
	readonly onAnswer: (text: string) => void;
};

/**
 * Questions the agent asked with ask_user: each with its options as choices
 * and a field for the user's own answer. Answered, it shows the reply.
 */
export function UserQuestionCard({
	item,
	reply,
	actions,
}: {
	item: UserQuestionItem;
	/** The user's answer, once given. */
	reply: string | null;
	actions?: UserQuestionActions;
}) {
	const [chosen, setChosen] = useState<string[][]>(
		() =>
			drafts.get(item.id)?.chosen.slice(0, item.questions.length) ??
			item.questions.map(() => []),
	);
	const [other, setOther] = useState<string[]>(
		() =>
			drafts.get(item.id)?.other.slice(0, item.questions.length) ??
			item.questions.map(() => ""),
	);
	// Only this card's own send locks it, briefly: another message the person
	// has in flight never does.
	const [sending, setSending] = useState(false);
	useEffect(() => {
		rememberDraft(item.id, { chosen, other });
	}, [item.id, chosen, other]);
	useEffect(() => {
		if (!sending) return;
		const timer = setTimeout(() => setSending(false), ANSWER_SENDING_MS);
		return () => clearTimeout(timer);
	}, [sending]);
	const answered = reply !== null;
	// An unanswered card always shows its choices; without actions here they are
	// read-only and the card says where to answer.
	const open = !answered;
	const inert = !actions || sending;
	const answers = item.questions.map((_, index) => [
		...chosen[index],
		...(other[index].trim() ? [other[index].trim()] : []),
	]);
	const complete = answers.every((answer) => answer.length > 0);
	function toggle(index: number, label: string, multi: boolean) {
		setChosen((current) =>
			current.map((labels, at) => {
				if (at !== index) return labels;
				if (!multi) return labels[0] === label ? [] : [label];
				return labels.includes(label)
					? labels.filter((value) => value !== label)
					: [...labels, label];
			}),
		);
		// A single-choice question takes either an option or a typed answer.
		if (!multi)
			setOther((current) =>
				current.map((value, at) => (at === index ? "" : value)),
			);
	}
	return (
		<section
			className="user-question"
			data-answered={answered || undefined}
			aria-label="Question from the agent"
		>
			{item.questions.map((question, index) => (
				<fieldset
					// biome-ignore lint/suspicious/noArrayIndexKey: a card's questions keep their order
					key={index}
					className="user-question-block"
					disabled={inert}
				>
					<legend className="user-question-title">
						<MessageCircleQuestion size={14} aria-hidden="true" />
						{question.header ? (
							<span className="user-question-chip">{question.header}</span>
						) : null}
						<span>{question.question}</span>
					</legend>
					{open ? (
						<>
							<div className="user-question-options">
								{question.options.map((option) => {
									const selected = chosen[index].includes(option.label);
									return (
										<button
											key={option.label}
											type="button"
											data-multi={question.multiSelect || undefined}
											aria-pressed={selected}
											className="user-question-option"
											data-selected={selected || undefined}
											onClick={() =>
												toggle(index, option.label, !!question.multiSelect)
											}
										>
											<span className="user-question-mark" aria-hidden="true">
												{selected ? <Check size={12} /> : null}
											</span>
											<span className="user-question-option-text">
												<span className="user-question-label">
													{option.label}
												</span>
												{option.description ? (
													<span className="user-question-description">
														{option.description}
													</span>
												) : null}
											</span>
										</button>
									);
								})}
							</div>
							<input
								className="user-question-other"
								value={other[index]}
								maxLength={USER_QUESTION_LIMITS.answer}
								placeholder="Or type your own answer"
								aria-label={`Your own answer: ${question.question}`}
								onChange={(event) => {
									const value = event.target.value;
									setOther((current) =>
										current.map((text, at) => (at === index ? value : text)),
									);
									if (!question.multiSelect && value.trim())
										setChosen((current) =>
											current.map((labels, at) => (at === index ? [] : labels)),
										);
								}}
							/>
						</>
					) : null}
				</fieldset>
			))}
			{open && (inert || actions?.working) ? (
				<p className="user-question-note" role="status">
					{!actions
						? "Answer in the chat that asked this."
						: sending
							? "Sending…"
							: "Working: your answer is sent and waits behind the current turn."}
				</p>
			) : null}
			{open ? (
				<footer className="user-question-actions">
					<button
						type="button"
						className="user-question-send"
						disabled={!complete || inert}
						onClick={() => {
							setSending(true);
							actions?.onAnswer(
								userQuestionAnswerText(item.questions, answers),
							);
						}}
					>
						Send answer
					</button>
				</footer>
			) : reply ? (
				<p className="user-question-reply">
					<Check size={14} aria-hidden="true" />
					<span className="user-question-answered">Answered</span>
					<span>{reply}</span>
				</p>
			) : null}
		</section>
	);
}
