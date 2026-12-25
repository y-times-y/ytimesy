import { describe, expect, it } from "vitest";
import { userQuestionAnswerText } from "#/domain/user-question";
import { answersGiven } from "@/lib/answers";

const questions = [
	{ question: "Which database?", header: "Database", options: [{ label: "Postgres" }, { label: "Postgres, managed" }] },
	{ question: "Which regions?", multiSelect: true, options: [{ label: "EU" }, { label: "US" }, { label: "Asia" }] },
] as unknown as Parameters<typeof answersGiven>[0];

describe("answersGiven", () => {
	it("reads back what the card sent", () => {
		const answers = [["Postgres"], ["EU", "Asia"]];
		expect(answersGiven(questions, userQuestionAnswerText(questions, answers))).toEqual(answers);
	});
	it("picks nothing for a typed answer", () => {
		expect(answersGiven(questions, userQuestionAnswerText(questions, [["MySQL"], []]))).toEqual([[], []]);
	});
});
