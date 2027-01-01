import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import {
	CHANGE_MACHINE_TOOL,
	machineChangeDetail,
} from "#/domain/machine-change-row";
import type { SessionItem } from "#/domain/session-item";
import { FileDiff } from "@/components/diff";
import { CodeBlock, Markdown } from "@/components/markdown";
import { Sheet } from "@/components/sheet";
import { Txt } from "@/components/ui";
import { stepLabel } from "@/lib/timeline";
import { chatFor } from "@/stores/chat";

/** One tool step in full: a command and its output, an edit's diff, a thought. */
export default function StepSheet() {
	const { projectId, chatId, itemId } = useLocalSearchParams<{
		projectId: string;
		chatId: string;
		itemId: string;
	}>();
	const chat = chatFor(projectId, chatId || null);
	const shown = useStore(chat.store, (state) =>
		state.items.find(({ id }) => id === itemId),
	);
	const [whole, setWhole] = useState<SessionItem | null>(null);
	const cut = shown?.kind === "dynamicToolCall" && shown.truncated === true;
	const holder =
		(shown?.kind === "dynamicToolCall" && shown.detailSession) || chatId;
	useEffect(() => {
		// The transcript keeps a long output's ends; the rest is read here.
		if (!cut) return;
		chat.detail(holder, itemId).then(
			(text) => text && setWhole(JSON.parse(text) as SessionItem),
			() => undefined,
		);
	}, [cut, holder, itemId, chat]);
	const item = whole ?? shown;
	if (!item)
		return (
			<Sheet title="Step">
				<Txt tone="secondary">This step is no longer in the thread.</Txt>
			</Sheet>
		);
	return (
		<Sheet testID="step-sheet" title={stepLabel(item).title}>
			<Detail item={item} />
		</Sheet>
	);
}

function Detail({ item }: { item: SessionItem }) {
	switch (item.kind) {
		case "reasoning":
			return <Markdown text={item.summaries.join("\n\n")} />;
		case "commandExecution":
			return (
				<>
					<CodeBlock language="command" text={item.command} />
					{item.output ? (
						<CodeBlock
							language={
								item.exitCode === null ? "output" : `exit ${item.exitCode}`
							}
							text={item.output}
						/>
					) : null}
				</>
			);
		case "fileChange":
			return item.changes.map((change) => (
				<FileDiff change={change} key={change.path} />
			));
		case "dynamicToolCall":
			if (item.tool === CHANGE_MACHINE_TOOL) {
				const { call, lines } = machineChangeDetail(item);
				return (
					<>
						<CodeBlock language="call" text={call} />
						{lines.length ? (
							<CodeBlock language="result" text={lines.join("\n")} />
						) : null}
					</>
				);
			}
			return (
				<>
					{item.input ? <CodeBlock language="input" text={item.input} /> : null}
					{item.output ? (
						<CodeBlock language="output" text={item.output} />
					) : null}
				</>
			);
		default:
			return null;
	}
}
