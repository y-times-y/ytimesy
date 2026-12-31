import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { requestedSecrets } from "#/domain/secret-request";
import type { ThreadAsk } from "#/domain/thread-ask";
import { QuestionCard, SecretsCard } from "@/components/asks";
import { Sheet } from "@/components/sheet";
import { Button, ErrorNote, Loading, Txt } from "@/components/ui";
import { call, errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { mayReachAi } from "@/stores/ai-permission";
import { noteChat, refresh, useApp } from "@/stores/app";
import { openChat } from "@/stores/here";

/** What a waiting thread asks, answered from the list without opening it. */
export default function AskSheet() {
	const { chatId, projectId } = useLocalSearchParams<{
		chatId: string;
		projectId: string;
	}>();
	const chat = useApp((state) => state.chats.find(({ id }) => id === chatId));
	const [ask, setAsk] = useState<ThreadAsk | null | undefined>();
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		call<ThreadAsk | null>("readThreadAsk", {
			projectId,
			threadId: chatId,
		}).then(setAsk, (cause) => setError(errorMessage(cause)));
	}, [projectId, chatId]);

	const answer = useCallback(
		async (text: string) => {
			setError(null);
			if (!(await mayReachAi())) return false;
			try {
				const sent = await call<{ ok: boolean; error?: string }>(
					"answerThread",
					{
						projectId,
						threadId: chatId,
						text,
					},
				);
				if (!sent.ok) throw new Error(sent.error ?? "Not sent. Try again.");
				noteChat(chatId, { turnStatus: "running", waitingOn: null });
				haptic("success");
				router.back();
				void refresh();
				return true;
			} catch (cause) {
				setError(errorMessage(cause));
				haptic("failure");
				return false;
			}
		},
		[projectId, chatId],
	);

	return (
		<Sheet testID="ask-sheet" title={chat?.title ?? "Thread"} typing>
			{error ? <ErrorNote message={error} /> : null}
			{ask === undefined && !error ? <Loading /> : null}
			{ask === null ? (
				<Txt tone="secondary">This thread no longer waits for an answer.</Txt>
			) : null}
			{ask?.kind === "question" ? (
				<QuestionCard answer={answer} questions={ask.item.questions} />
			) : null}
			{ask?.kind === "secret" ? (
				<SecretsCard
					answer={answer}
					projectId={projectId}
					secrets={requestedSecrets(ask.item)}
				/>
			) : null}
			{chat ? (
				<Button
					kind="quiet"
					onPress={() => {
						router.back();
						openChat(chat);
					}}
					title="Open thread"
				/>
			) : null}
		</Sheet>
	);
}
