import { attachmentLimitError } from "./attachment-encoding";

/**
 * What adding files to a message does. In a chat on this computer
 * (`pathOf` answers a file's path; "" for one that is not on disk) a video and
 * any file over the limits goes in as its path: the agent reads the file where
 * it is, nothing is copied and no size is too big. Everything else is attached.
 * A path is quoted: it may have spaces, and a message that starts with a bare
 * "/" would be read as a command.
 */
export function attachOrName(
	attached: readonly File[],
	added: readonly File[],
	pathOf: ((file: File) => string) | null,
): { files: File[]; paths: string[] } {
	const files = [...attached];
	const paths: string[] = [];
	for (const file of added) {
		const path =
			file.type.startsWith("video/") || attachmentLimitError([...files, file])
				? pathOf?.(file)
				: "";
		if (path) paths.push(`"${path}"`);
		else files.push(file);
	}
	return { files, paths };
}
