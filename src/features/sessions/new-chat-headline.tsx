import type { ReactNode } from "react";

/**
 * The first line of a new chat, over the message box. With a project chosen
 * its name ends the sentence and is the picker; without one the picker is a
 * single button under the question.
 */
export function NewChatHeadline({
	named,
	children,
	note,
}: {
	/** A project (or a folder on the computer) is chosen. */
	readonly named: boolean;
	/** The picker: ProjectPicker or LocalFolderChip. */
	readonly children: ReactNode;
	/** One line about the project, under the headline. */
	readonly note?: ReactNode;
}) {
	return (
		<div className="new-chat-headline" data-kind="new-chat-headline">
			{named ? (
				<h2>
					<span>What should we build in</span> {children}
				</h2>
			) : (
				<>
					<h2>What should we work on?</h2>
					{children}
				</>
			)}
			{note}
		</div>
	);
}
