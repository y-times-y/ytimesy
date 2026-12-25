import type { UserQuestion } from "#/domain/user-question";

/** The options a card's own answer text (`userQuestionAnswerText`) picked, per question. */
export function answersGiven(
	questions: readonly UserQuestion[],
	reply: string,
): readonly (readonly string[])[] {
	const lines = reply.split("\n");
	return questions.map(({ header, question, options }, index) => {
		const given = (lines[index] ?? "").slice(`${header ?? question}: `.length);
		return options
			.map(({ label }) => label)
			.filter((label) => `, ${given}, `.includes(`, ${label}, `));
	});
}
