import { Check } from "lucide-react-native";
import { useEffect, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import {
	type PushApprovalRequest,
	type PushCardState,
	pushAnswerLine,
	pushApprovalQuestion,
} from "#/domain/push-approval";
import {
	type RequestedSecret,
	secretsAnsweredText,
} from "#/domain/secret-request";
import {
	type UserQuestion,
	userQuestionAnswerText,
} from "#/domain/user-question";
import { answersGiven } from "@/lib/answers";
import { call, errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { secretsCardNote, secretsCardTitle } from "@/lib/project-settings";
import { color, radius, space, type } from "@/lib/theme";
import { saveSecret } from "@/stores/project-settings";
import { SecretField } from "./secret-field";
import { Button, Card, ErrorNote, Icon, Press, Txt } from "./ui";

/** Sends the person's answer; false when it did not go. */
export type Answer = (text: string) => Promise<boolean>;

/** The card's answer has one line per question: a typed one cannot add more. */
const oneLine = (text: string) => text.replace(/\s*\n\s*/g, " ");

/** The agent's questions: one tap answers a single choice, and any answer can be typed. */
export function QuestionCard({
	questions,
	answer,
	reply = null,
}: {
	questions: readonly UserQuestion[];
	answer: Answer;
	/** The answer already given: the card shows it and is closed. */
	reply?: string | null;
}) {
	const answered = reply !== null;
	const given = reply === null ? [] : answersGiven(questions, reply);
	const [picked, setPicked] = useState<readonly (readonly string[])[]>([]);
	const [typed, setTyped] = useState("");
	const [busy, setBusy] = useState(false);
	const oneTap = questions.length === 1 && !questions[0]?.multiSelect;

	const submit = async (answers: readonly (readonly string[])[]) => {
		setBusy(true);
		await answer(userQuestionAnswerText(questions, answers));
		setBusy(false);
	};
	const pick = (index: number, label: string) => {
		haptic("select");
		if (oneTap) return void submit([[label]]);
		setPicked((before) =>
			questions.map((question, at) => {
				const chosen = before[at] ?? [];
				if (at !== index) return chosen;
				if (!question.multiSelect) return [label];
				return chosen.includes(label)
					? chosen.filter((other) => other !== label)
					: [...chosen, label];
			}),
		);
	};
	const own = typed.trim();
	const ready = own
		? questions.length === 1
		: questions.every((_, index) => (picked[index] ?? []).length > 0);

	return (
		<Card testID="question-card">
			{questions.map((question, index) => (
				<View key={question.question} style={styles.question}>
					{question.header ? (
						<Txt size="tiny" tone="muted" weight="600">
							{question.header}
						</Txt>
					) : null}
					<Txt size="body" tone="strong" weight="600">
						{question.question}
					</Txt>
					{question.options.map((option) => {
						const selected =
							(answered ? given : picked)[index]?.includes(option.label) ??
							false;
						return (
							<Press
								accessibilityLabel={option.label}
								accessibilityState={{ selected }}
								disabled={answered || busy}
								quietlyDisabled={answered}
								key={option.label}
								onPress={() => pick(index, option.label)}
								style={[styles.option, selected ? styles.selected : null]}
							>
								<Txt size="label" weight="500">
									{option.label}
								</Txt>
								{option.description ? (
									<Txt size="small" tone="secondary">
										{option.description}
									</Txt>
								) : null}
							</Press>
						);
					})}
				</View>
			))}
			{!answered && questions.length === 1 ? (
				<TextInput
					accessibilityLabel="Your own answer"
					editable={!busy}
					keyboardAppearance="dark"
					maxFontSizeMultiplier={1.6}
					multiline
					onChangeText={setTyped}
					placeholder="Or write your own answer"
					placeholderTextColor={color.muted}
					style={styles.input}
					value={typed}
				/>
			) : null}
			{!answered && (!oneTap || own) ? (
				<Button
					busy={busy}
					disabled={!ready}
					onPress={() =>
						submit(own ? [[...(picked[0] ?? []), oneLine(own)]] : picked)
					}
					title="Send answer"
				/>
			) : null}
		</Card>
	);
}

/**
 * Secrets the agent asked for. Values go straight to the project's settings
 * over the network and are never written to the phone or the transcript.
 */
export function SecretsCard({
	projectId,
	secrets,
	answer,
}: {
	projectId: string;
	secrets: readonly RequestedSecret[];
	answer: Answer;
}) {
	const [values, setValues] = useState<Readonly<Record<string, string>>>({});
	const [saved, setSaved] = useState<readonly string[]>([]);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const filled = secrets.filter(
		({ name }) => values[name]?.trim() && !saved.includes(name),
	);

	const submit = async (given: readonly RequestedSecret[]) => {
		setBusy(true);
		setError(null);
		const answers = await Promise.allSettled(
			given.map(({ name, secretKind }) =>
				saveSecret(projectId, {
					name,
					value: values[name] ?? "",
					kind: secretKind,
				}),
			),
		);
		const done = [
			...saved,
			...given
				.filter((_, index) => answers[index]?.status === "fulfilled")
				.map(({ name }) => name),
		];
		setSaved(done);
		// One that is saved is not kept on screen or in memory.
		setValues((before) =>
			Object.fromEntries(
				Object.entries(before).filter(([name]) => !done.includes(name)),
			),
		);
		const refused = answers.find((result) => result.status === "rejected");
		if (refused) setError(errorMessage(refused.reason));
		else
			await answer(
				secretsAnsweredText(
					done,
					secrets
						.map(({ name }) => name)
						.filter((name) => !done.includes(name)),
				),
			);
		setBusy(false);
	};

	return (
		<Card testID="secrets-card">
			<Txt size="body" tone="strong" weight="600">
				{secretsCardTitle(secrets)}
			</Txt>
			{secrets.map(({ name, reason, replace }) => (
				<View key={name} style={styles.question}>
					<View style={styles.secretName}>
						<Txt size="code" style={styles.shrink}>
							{name}
						</Txt>
						{saved.includes(name) ? (
							<View style={styles.saved}>
								<Icon of={Check} size={15} tint={color.success} />
								<Txt size="small" tone="success">
									Saved
								</Txt>
							</View>
						) : null}
					</View>
					{reason ? (
						<Txt size="small" tone="secondary">
							{reason}
						</Txt>
					) : null}
					{saved.includes(name) ? null : (
						<SecretField
							disabled={busy}
							label={name}
							onChange={(value) =>
								setValues((before) => ({ ...before, [name]: value }))
							}
							placeholder={replace ? "Paste the new value" : "Paste the value"}
							value={values[name] ?? ""}
						/>
					)}
					{replace && !saved.includes(name) ? (
						<Txt size="small" tone="muted">
							Replaces the current value.
						</Txt>
					) : null}
				</View>
			))}
			<Txt size="small" tone="muted">
				{secretsCardNote(secrets)}
			</Txt>
			{error ? <ErrorNote message={error} /> : null}
			<View style={styles.actions}>
				<Button
					disabled={busy}
					kind="quiet"
					onPress={() => submit([])}
					style={styles.action}
					title="Skip"
				/>
				<Button
					busy={busy}
					disabled={!filled.length && !saved.length}
					onPress={() => submit(filled)}
					style={styles.action}
					title={
						// Saved, but the agent was not told: a refused answer goes again.
						!filled.length && saved.length
							? "Continue"
							: secrets.every(({ replace }) => replace)
								? "Replace"
								: "Save"
					}
				/>
			</View>
		</Card>
	);
}

/** A push to the default branch that waits for the person. */
export function PushCard({
	sessionId,
	itemId,
	request,
	settled,
}: {
	sessionId: string;
	itemId: string;
	request: PushApprovalRequest;
	/** The answer the transcript already holds. */
	settled: PushCardState;
}) {
	const [state, setState] = useState<PushCardState | null>(
		settled.answer === "pending" ? null : settled,
	);
	const [busy, setBusy] = useState<"push" | "cancelPush" | null>(null);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		// An unanswered card may have expired, or been answered elsewhere.
		if (settled.answer !== "pending") return setState(settled);
		let current = true;
		call<PushCardState>("pushStatus", { sessionId, itemId }).then(
			(answer) => current && setState(answer),
			(cause) => current && setError(errorMessage(cause)),
		);
		return () => {
			current = false;
		};
	}, [sessionId, itemId, settled]);

	const act = async (action: "push" | "cancelPush") => {
		setBusy(action);
		setError(null);
		try {
			const next = await call<PushCardState>(action, { sessionId, itemId });
			setState(next);
			haptic(next.answer === "failed" ? "failure" : "success");
		} catch (cause) {
			setError(errorMessage(cause));
			haptic("failure");
		} finally {
			setBusy(null);
		}
	};
	const waiting = !state || state.answer === "pending";
	return (
		<Card testID="push-card">
			<Txt size="body" tone="strong" weight="600">
				{pushApprovalQuestion(request)}
			</Txt>
			{request.summary ? (
				<Txt size="label" tone="secondary">
					{request.summary}
				</Txt>
			) : null}
			{error ? <ErrorNote message={error} /> : null}
			{waiting ? (
				<View style={styles.actions}>
					<Button
						busy={busy === "cancelPush"}
						disabled={busy !== null || !state}
						kind="quiet"
						onPress={() => act("cancelPush")}
						style={styles.action}
						title="Cancel"
					/>
					<Button
						busy={busy === "push"}
						disabled={busy !== null || !state}
						onPress={() => act("push")}
						style={styles.action}
						title="Push"
					/>
				</View>
			) : (
				<Txt
					size="label"
					tone={state.answer === "pushed" ? "success" : "muted"}
				>
					{pushAnswerLine(request.branch, state)}
				</Txt>
			)}
		</Card>
	);
}

const styles = StyleSheet.create({
	question: { gap: space.sm },
	option: {
		backgroundColor: color.press,
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: radius.md,
		borderWidth: 1,
		gap: 2,
		justifyContent: "center",
		minHeight: 48,
		paddingHorizontal: space.md,
		paddingVertical: space.sm + 2,
	},
	selected: { backgroundColor: color.selected, borderColor: color.secondary },
	input: {
		...type.label,
		backgroundColor: color.code,
		borderColor: color.line,
		borderRadius: radius.md,
		borderWidth: 1,
		color: color.text,
		maxHeight: 120,
		minHeight: 46,
		paddingHorizontal: space.md,
		paddingVertical: space.md,
	},
	secretName: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.sm,
		justifyContent: "space-between",
	},
	shrink: { flexShrink: 1 },
	saved: { alignItems: "center", flexDirection: "row", gap: space.xs },
	actions: { flexDirection: "row", gap: space.sm },
	action: { flex: 1 },
});
