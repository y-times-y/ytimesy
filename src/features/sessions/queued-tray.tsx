import { Paperclip, X } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { chatEvent } from "#/domain/chat-event";
import { isInternalChildTaskMessage } from "#/domain/child-task-activity";
import { isSetupRequestMessage } from "#/domain/environment-setup";
import {
	isQueuedUserMessage,
	type SessionItem,
	type UserMessageItem,
} from "#/domain/session-item";
import { waitingWords } from "#/domain/waiting-message";
import { useAutoGrow } from "../app/use-auto-grow";
import { MentionText } from "./agent-chip";

type QueuedActions = {
	readonly onRemove?: (messageId: string) => void;
	readonly onEdit?: (messageId: string, text: string) => void;
	/** Sends it now; with `text` when it was being edited. */
	readonly onSend?: (messageId: string, text?: string) => void;
};

/**
 * A message somebody wrote that the agent has not taken yet: it waits on the
 * message box. An event or the setup's request is nobody's message to edit or
 * send, so those keep their line in the chat.
 */
export const waitsInTray = (item: UserMessageItem) =>
	item.queued === true &&
	!isInternalChildTaskMessage(item.text ?? "") &&
	!chatEvent(item) &&
	!isSetupRequestMessage(item.text);

/** The messages waiting behind the running turn, joined to the message box. */
export function QueuedTray({
	items,
	stopping = false,
	...actions
}: {
	items: readonly SessionItem[];
	stopping?: boolean;
} & QueuedActions) {
	const waiting = items.filter(isQueuedUserMessage).filter(waitsInTray);
	const list = useRef<HTMLUListElement>(null);
	const last = waiting.at(-1)?.id;
	// The one just sent is the one to see when they no longer all fit.
	useEffect(() => {
		if (last && list.current)
			list.current.scrollTop = list.current.scrollHeight;
	}, [last]);
	if (!waiting.length) return null;
	return (
		<div className="queued-tray">
			<ul ref={list} aria-label="Waiting messages">
				{waiting.map((item) => (
					<QueuedMessage
						key={item.id}
						item={item}
						stopping={stopping}
						{...actions}
					/>
				))}
			</ul>
		</div>
	);
}

const QueuedMessage = memo(function QueuedMessage({
	item,
	stopping,
	onRemove,
	onEdit,
	onSend,
}: { item: UserMessageItem; stopping: boolean } & QueuedActions) {
	const [draft, setDraft] = useState<string | null>(null);
	const field = useRef<HTMLTextAreaElement>(null);
	useAutoGrow(field, draft ?? "");
	const editing = draft !== null;
	useEffect(() => {
		if (editing) field.current?.focus();
	}, [editing]);
	const shown = (draft ?? item.text).trim();
	const words = waitingWords(item);
	// In a computer's own queue: only what the app holding it takes.
	const changeable = !item.onComputer || item.changeable === true;
	const canSend = onSend && changeable && !item.heldForSetup && !item.released;
	const save = () => {
		if (!shown) return;
		onEdit?.(item.id, shown);
		setDraft(null);
	};
	return (
		<li
			data-role="user"
			data-queued="true"
			data-editing={editing ? "true" : undefined}
		>
			{editing ? (
				<textarea
					ref={field}
					className="session-queued-edit"
					aria-label="Edit queued message"
					rows={1}
					value={draft}
					onChange={(event) => setDraft(event.currentTarget.value)}
					onKeyDown={(event) => {
						if (event.nativeEvent.isComposing) return;
						if (event.key === "Escape") {
							event.stopPropagation();
							setDraft(null);
						} else if (event.key === "Enter" && !event.shiftKey) {
							event.preventDefault();
							save();
						}
					}}
				/>
			) : (
				<p className="queued-tray-text" title={words.text || undefined}>
					{words.from ? (
						<span className="queued-tray-from">{words.from}</span>
					) : null}
					{item.attachments?.length ? (
						<Paperclip size={13} strokeWidth={1.5} aria-hidden="true" />
					) : null}
					{words.text ? (
						<MentionText text={words.text} />
					) : (
						item.attachments?.map(({ name }) => name).join(", ")
					)}
				</p>
			)}
			<div className="session-queued-note">
				{/* The button says enough to who sees it; the words are for who hears it. */}
				<span
					role="status"
					className={canSend && !stopping ? "sr-only" : undefined}
				>
					{item.heldForSetup
						? "Waiting for setup"
						: stopping
							? "Stopping…"
							: item.released
								? "Sending now"
								: "Queued in this chat"}
				</span>
				{onEdit && changeable && words.from === null ? (
					editing ? (
						<>
							<button
								type="button"
								className="session-queued-action"
								onClick={() => setDraft(null)}
							>
								Cancel
							</button>
							<button
								type="button"
								className="session-queued-action"
								disabled={!shown}
								onClick={save}
							>
								Save
							</button>
						</>
					) : (
						<button
							type="button"
							className="session-queued-action"
							aria-label="Edit queued message"
							onClick={() => setDraft(item.text)}
						>
							Edit
						</button>
					)
				) : null}
				{canSend ? (
					<button
						type="button"
						className="session-queued-send"
						aria-label="Send queued message"
						title="The agent reads it right away, after any running tool"
						disabled={!shown}
						onClick={() => {
							onSend(item.id, editing ? shown : undefined);
							setDraft(null);
						}}
					>
						Send now
					</button>
				) : null}
				{onRemove && item.changeable !== false && !editing ? (
					<button
						type="button"
						className="session-queued-remove"
						aria-label="Remove queued message"
						title="Remove"
						onClick={() => onRemove(item.id)}
					>
						<X size={14} strokeWidth={1.5} aria-hidden="true" />
					</button>
				) : null}
			</div>
		</li>
	);
});
