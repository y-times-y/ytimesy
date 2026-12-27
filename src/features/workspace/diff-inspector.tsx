import { ChevronDown } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { diffPreviewHunks } from "#/domain/diff-preview";
import {
	fileChangeDisplayPath,
	fileChangesHeading,
} from "#/domain/file-change-copy";
import { filePreviewKind, noDiffLine } from "#/domain/file-preview";
import { diffInput } from "#/domain/mod-part-inputs";
import type { FileChangeEntry } from "#/domain/session-item";
import { sourceLanguageFromPath } from "#/domain/source-language";
import { fileChangeForPath } from "#/domain/workspace-file-tree";
import { ModPart } from "../mods/mod-parts";
import { FileChangeCounts } from "../sessions/file-change-counts";
import { DiffHunkPreview, type DiffLineComments } from "./diff-hunk-preview";
import {
	LocalImagePreview,
	PreviewModeSwitch,
	WorkspaceDiffPreview,
} from "./file-preview";
import type { LocalChatFiles } from "./local-chat-files";
import { LocalFileButton } from "./local-file-button";

/** Space left above a focused file when the panel scrolls to it. */
const FOCUS_MARGIN_PX = 8;

/**
 * The panel's scrollTop that puts a file's header at its top: `target.top`
 * and `panel.top` are where they are drawn now (getBoundingClientRect).
 */
export function focusedScrollTop(
	panel: { top: number; scrollTop: number },
	target: { top: number },
	margin = FOCUS_MARGIN_PX,
): number {
	return Math.max(0, panel.scrollTop + target.top - panel.top - margin);
}

/** The nearest ancestor that scrolls vertically (the inspector's body). */
function scrollingParent(element: HTMLElement): HTMLElement | null {
	for (let node = element.parentElement; node; node = node.parentElement) {
		const overflow = getComputedStyle(node).overflowY;
		if (
			(overflow === "auto" || overflow === "scroll") &&
			node.scrollHeight > node.clientHeight
		)
			return node;
	}
	return null;
}

export function DiffInspector({
	changes,
	selectedPath,
	projectId,
	sessionId,
	lineComments,
	header,
	local,
	renderedPreview = true,
}: {
	/** The chat's files on this computer, when it runs here. */
	local?: LocalChatFiles;
	/** The rendered preview reads the cloud checkout: off for a chat on a computer. */
	renderedPreview?: boolean;
	changes: readonly FileChangeEntry[];
	selectedPath?: string;
	projectId?: string;
	sessionId?: string;
	/** Comments on lines, when the diff is a pull request under review. */
	lineComments?: DiffLineComments;
	/** Extra controls beside the heading (Review changes). */
	header?: ReactNode;
}) {
	const heading = fileChangesHeading(changes);
	return (
		<section className="diff-inspector" aria-label="Code changes">
			<header className="diff-inspector-header">
				<span>{heading.label}</span>
				<FileChangeCounts
					additions={heading.additions}
					deletions={heading.deletions}
				/>
				{header}
			</header>
			<ul className="diff-file-list">
				{changes.map((change, index) => (
					<li key={`${change.change}:${change.path}`}>
						<DiffFilePreview
							projectId={projectId}
							sessionId={sessionId}
							change={change}
							lineComments={lineComments}
							renderedPreview={renderedPreview}
							local={local}
							defaultOpen={index === 0 && !selectedPath}
							selected={
								fileChangeForPath(
									selectedPath ? [change] : [],
									selectedPath ?? "",
								) != null
							}
						/>
					</li>
				))}
			</ul>
		</section>
	);
}

export function DiffFilePreview({
	change,
	defaultOpen,
	selected = false,
	projectId,
	sessionId,
	lineComments,
	local,
	renderedPreview = true,
}: {
	local?: LocalChatFiles;
	renderedPreview?: boolean;
	change: FileChangeEntry;
	defaultOpen: boolean;
	selected?: boolean;
	projectId?: string;
	sessionId?: string;
	lineComments?: DiffLineComments;
}) {
	const path = fileChangeDisplayPath(change.path);
	const slash = path.lastIndexOf("/");
	const filename = path.slice(slash + 1);
	const directory = slash >= 0 ? path.slice(0, slash + 1) : "";
	const language = sourceLanguageFromPath(change.path);
	const hunks = diffPreviewHunks(change);
	const shownLines = hunks
		.flatMap((hunk) => hunk.lines)
		.filter((line) => line.kind !== "ctx").length;
	const openFile =
		local && change.change !== "delete" ? (
			<LocalFileButton local={local} path={change.path} />
		) : null;
	const image = filePreviewKind(change.path) === "image";
	const [open, setOpen] = useState(defaultOpen || selected);
	const previewable =
		renderedPreview && filePreviewKind(change.path) !== "code";
	// An image has no code to show: a chat in the cloud opens on its picture.
	const [mode, setMode] = useState<"preview" | "code">(
		previewable && image && projectId && sessionId ? "preview" : "code",
	);
	const element = useRef<HTMLDetailsElement>(null);
	useEffect(() => {
		if (!selected) return;
		setOpen(true);
		// The focused file (an edit's, clicked in the chat) scrolls into view;
		// its panel only, never the page around it.
		const frame = requestAnimationFrame(() => {
			const file = element.current;
			const panel = file ? scrollingParent(file) : null;
			if (!file || !panel) return;
			panel.scrollTop = focusedScrollTop(
				{ top: panel.getBoundingClientRect().top, scrollTop: panel.scrollTop },
				file.getBoundingClientRect(),
			);
		});
		return () => cancelAnimationFrame(frame);
	}, [selected]);
	return (
		<details
			ref={element}
			className="diff-file"
			data-selected={selected ? "true" : undefined}
			open={open}
			onToggle={(event) => setOpen(event.currentTarget.open)}
		>
			<summary title={change.path}>
				<ChevronDown
					className="diff-file-chevron"
					size={14}
					aria-hidden="true"
				/>
				<span className="diff-file-label">
					<span className="file-change-name">{filename}</span>
					<span className="diff-file-directory">{directory}</span>
				</span>
				<span className="diff-file-meta">
					<FileChangeCounts
						additions={change.additions}
						deletions={change.deletions}
					/>
					{change.change === "add" ? (
						<span className="diff-file-badge">New</span>
					) : null}
				</span>
			</summary>
			{previewable ? (
				<div className="diff-preview-controls">
					<PreviewModeSwitch mode={mode} onChange={setMode} />
				</div>
			) : null}
			{mode === "preview" && open ? (
				<WorkspaceDiffPreview
					path={change.path}
					projectId={projectId}
					sessionId={sessionId}
				/>
			) : hunks.length === 0 ? (
				change.preview ? (
					<>
						<p className="diff-preview-empty">
							Source line numbers unavailable for this preview.
						</p>
						<pre className="diff-preview">{change.preview}</pre>
					</>
				) : (
					<>
						{local && image && open && change.change !== "delete" ? (
							<LocalImagePreview path={change.path} local={local} />
						) : null}
						<p className="diff-preview-empty">
							{noDiffLine(change)} {openFile}
						</p>
					</>
				)
			) : (
				// A diff mod draws only open files (closed ones load nothing).
				<ModPart
					partKey={open ? "diff" : null}
					input={() => diffInput(change, hunks)}
				>
					<div className="diff-preview">
						{hunks.map((hunk, index) => {
							const previous = hunks[index - 1];
							const skipped = previous
								? hunk.newStart -
									previous.newStart -
									previous.lines.filter((line) => line.newNumber !== null)
										.length
								: 0;
							return (
								<Fragment key={`${hunk.oldStart}:${hunk.newStart}`}>
									{skipped > 0 ? (
										<div className="diff-context-gap">
											<span>
												{skipped} unmodified {skipped === 1 ? "line" : "lines"}
											</span>
										</div>
									) : null}
									<DiffHunkPreview
										preview={hunk}
										language={language}
										path={change.path}
										lineComments={lineComments}
									/>
								</Fragment>
							);
						})}
						{shownLines < change.additions + change.deletions ? (
							<p className="diff-preview-empty">
								Only the first part is shown. {openFile}
							</p>
						) : null}
					</div>
				</ModPart>
			)}
		</details>
	);
}
