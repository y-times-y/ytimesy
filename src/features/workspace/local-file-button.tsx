import { useState } from "react";
import { fileOpenLabel } from "#/domain/file-preview";
import type { LocalChatFiles } from "./local-chat-files";
import { canOpenLocalFiles, openLocalFile } from "./local-chat-files";

/** Plays or opens a file of a chat on this computer, or shows it in its folder. */
export function LocalFileButton({
	local,
	path,
}: {
	local: LocalChatFiles;
	path: string;
}) {
	const [problem, setProblem] = useState<string | null>(null);
	if (!canOpenLocalFiles()) return null;
	return (
		<>
			<button
				type="button"
				className="session-inline-action"
				onClick={() => {
					setProblem(null);
					openLocalFile(local, path).catch((error: Error) =>
						setProblem(error.message),
					);
				}}
			>
				{fileOpenLabel(path)}
			</button>
			{problem ? <span role="alert"> {problem}</span> : null}
		</>
	);
}
