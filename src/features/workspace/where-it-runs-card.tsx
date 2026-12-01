import { Copy, FolderOpen, GitBranch, Laptop } from "lucide-react";
import { toast } from "sonner";
import { localChatBranch } from "#/domain/local-route";
import { middleTruncate } from "#/domain/local-setup-view";

/** What the file manager is called on this computer. */
export function fileManagerLabel(platform: string | undefined) {
	if (platform === "darwin") return "Show in Finder";
	if (platform === "win32") return "Show in Explorer";
	return "Show in file manager";
}

export type ChatPlace = {
	readonly sessionId: string;
	/** The computer's name; null while it is not known. */
	readonly computerName: string | null;
	readonly folder: string | null;
	/** Set only in the desktop app on the computer the chat runs on. */
	readonly reveal?: { readonly platform: string; readonly run: () => void };
};

/** Where a chat on a computer runs: the computer, its folder and the chat's branch. */
export function WhereItRunsCard({ place }: { place: ChatPlace }) {
	const branch = localChatBranch(place.sessionId);
	const copyBranch = () =>
		navigator.clipboard.writeText(branch).then(
			() => toast("Branch copied"),
			() => toast.error("Couldn't copy to the clipboard."),
		);
	return (
		<section
			className="where-it-runs-card"
			data-kind="where-it-runs"
			aria-label="Where it runs"
		>
			<Laptop size={16} aria-hidden />
			<div className="where-it-runs-lines">
				<strong>{place.computerName ?? "Your computer"}</strong>
				{place.folder ? (
					<small title={place.folder}>{middleTruncate(place.folder, 44)}</small>
				) : null}
				<small className="where-it-runs-branch" title={branch}>
					<GitBranch size={12} aria-hidden />
					{branch}
				</small>
			</div>
			<div className="where-it-runs-actions">
				<button
					type="button"
					className="where-it-runs-button"
					aria-label="Copy branch"
					title="Copy branch"
					onClick={copyBranch}
				>
					<Copy size={14} aria-hidden />
				</button>
				{place.reveal ? (
					<button
						type="button"
						className="where-it-runs-button"
						aria-label={fileManagerLabel(place.reveal.platform)}
						title={fileManagerLabel(place.reveal.platform)}
						onClick={place.reveal.run}
					>
						<FolderOpen size={14} aria-hidden />
					</button>
				) : null}
			</div>
		</section>
	);
}
