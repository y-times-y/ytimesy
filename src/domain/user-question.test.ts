import { expect, it } from "vitest";
import { applyApiProgress } from "./api-progress";
import { SessionItemId } from "./ids";
import type { SessionItem } from "./session-item";
import {
	askedQuestions,
	isQuestionAnswer,
	questionActionsState,
	userQuestionAnswerText,
	userQuestionReply,
} from "./user-question";

const database = {
	question: "Which database should the app use?",
	header: "Database",
	options: [
		{ label: "Postgres (recommended)", description: "Managed, scales well" },
		{ label: "SQLite" },
	],
};

it("keeps only well-formed questions, trimmed and bounded", () => {
	expect(askedQuestions({ asked: true, questions: [database] }, false)).toEqual(
		[database],
	);
	// A question needs at least two labelled options.
	expect(
		askedQuestions(
			{
				asked: true,
				questions: [{ question: "Go?", options: [{ label: "Yes" }] }],
			},
			false,
		),
	).toBeNull();
	expect(
		askedQuestions({ asked: true, questions: [database] }, true),
	).toBeNull();
	expect(askedQuestions({ asked: false }, false)).toBeNull();
	const long = askedQuestions(
		{
			asked: true,
			questions: [
				{
					question: "x".repeat(500),
					options: [{ label: "a".repeat(90) }, { label: "b" }, { label: " " }],
				},
			],
		},
		false,
	);
	expect(long?.[0].question).toHaveLength(300);
	expect(long?.[0].options.map((option) => option.label.length)).toEqual([
		60, 1,
	]);
});

it("answers in one line per question, naming each by its chip", () => {
	expect(
		userQuestionAnswerText(
			[database, { ...database, header: undefined, multiSelect: true }],
			[["Postgres (recommended)"], ["SQLite", "Something else"]],
		),
	).toBe(
		"Database: Postgres (recommended)\nWhich database should the app use?: SQLite, Something else",
	);
});

it("records an accepted ask_user call as a question card and finds its reply", () => {
	const asked = applyApiProgress([], "t1", {
		type: "tool-result",
		id: "call-1",
		name: "ask_user",
		output: { asked: true, questions: [database] },
	});
	expect(asked).toEqual([
		expect.objectContaining({ kind: "userQuestion", questions: [database] }),
	]);
	const question = asked[0] as SessionItem;
	expect(userQuestionReply(asked, question.id)).toBeNull();
	const answered: SessionItem[] = [
		...asked,
		{
			kind: "userMessage",
			id: SessionItemId("u2"),
			text: "Database: SQLite",
		},
	];
	expect(userQuestionReply(answered, question.id)).toBe("Database: SQLite");
});

const asking = (): SessionItem[] =>
	applyApiProgress([], "t1", {
		type: "tool-result",
		id: "call-1",
		name: "ask_user",
		output: { asked: true, questions: [database] },
	});
const typed = (id: string, text: string): SessionItem => ({
	kind: "userMessage",
	id: SessionItemId(id),
	text,
});

it("a message the person types is never the card's answer", () => {
	const asked = asking();
	const card = asked[0] as SessionItem;
	const withTyped = [
		...asked,
		typed("u2", "Actually, can you check the logs first?"),
	];
	expect(userQuestionReply(withTyped, card.id)).toBeNull();
	// even when it merely mentions an option
	expect(
		userQuestionReply([...asked, typed("u3", "SQLite")], card.id),
	).toBeNull();
	expect(
		userQuestionReply([...asked, typed("u4", "Database")], card.id),
	).toBeNull();
});

it("the card is answered by its own answer text, later than a typed message, and by no other card's", () => {
	const asked = asking();
	const card = asked[0] as SessionItem;
	const items = [
		...asked,
		typed("u2", "wait, one thing first"),
		typed("u3", "Database: SQLite"),
	];
	expect(userQuestionReply(items, card.id)).toBe("Database: SQLite");
	// a newer card takes the answers after it
	const second = {
		...(card as object),
		id: SessionItemId("q2"),
	} as SessionItem;
	const both = [
		...asked,
		typed("u2", "x"),
		second,
		typed("u3", "Database: SQLite"),
	];
	expect(userQuestionReply(both, card.id)).toBeNull();
	expect(userQuestionReply(both, second.id)).toBe("Database: SQLite");
});

it("isQuestionAnswer matches the text the card builds, line by line", () => {
	const questions = [
		database,
		{ ...database, header: undefined, question: "Which cache?" },
	];
	const text = userQuestionAnswerText(questions, [["SQLite"], ["Redis"]]);
	expect(isQuestionAnswer(questions, text)).toBe(true);
	expect(isQuestionAnswer(questions, "Database: SQLite")).toBe(false);
	expect(isQuestionAnswer(questions, "hello")).toBe(false);
	expect(isQuestionAnswer([], "Database: SQLite")).toBe(false);
});

it("the card is answerable whenever it is visible: only its own send, never another message in flight, disables it", () => {
	expect(questionActionsState({ busy: true, turnStatus: "running" })).toEqual({
		disabled: false,
		working: true,
	});
	expect(
		questionActionsState({ busy: true, turnStatus: "idle" }).disabled,
	).toBe(false);
});
