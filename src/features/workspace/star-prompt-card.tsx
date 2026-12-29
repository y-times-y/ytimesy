import { X } from "lucide-react";
import { Button } from "#/components/ui/button";
import { GithubMark } from "./github-mark";

export type StarPromptCardState = "ask" | "starring" | "thanks";

/**
 * The "Star on GitHub" card: one line, top right under the header, built like
 * the desktop update note (theme tokens, the app's buttons). Never at the
 * bottom: the message box moves up as the agents list grows, and the card then
 * covered Stop and Send. Inside a 16 px margin on a narrow window.
 */
export function StarPromptCard(props: {
	readonly state: StarPromptCardState;
	/** Fading out (after the thanks, or after a dismissal). */
	readonly leaving?: boolean;
	/** The login cannot star: the button is a link to this page (no popup blocker in the way). */
	readonly href?: string;
	readonly onStar: () => void;
	readonly onDismiss: () => void;
}) {
	const busy = props.state === "starring";
	return (
		<div
			role="status"
			aria-live="polite"
			data-star-prompt={props.state}
			className={`star-prompt pointer-events-none fixed right-4 top-14 z-[240] max-w-[calc(100vw-2rem)] transition-opacity duration-200 motion-reduce:transition-none ${props.leaving ? "opacity-0" : "opacity-100"}`}
		>
			<div className="pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border bg-background py-2 pr-2 pl-3 text-xs shadow-sm animate-in fade-in-0 slide-in-from-top-2 duration-200 motion-reduce:animate-none">
				<span className="flex min-w-0 items-center gap-2 font-medium text-foreground">
					<GithubMark size={14} />
					{props.state === "thanks"
						? "Thanks for the star!"
						: "Enjoying ytimesy? Star it on GitHub"}
				</span>
				{props.state === "thanks" ? null : (
					<span className="ml-auto flex items-center gap-1">
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="text-muted-foreground"
							disabled={busy}
							onClick={props.onDismiss}
						>
							Not now
						</Button>
						{props.href ? (
							<Button asChild size="sm">
								<a
									href={props.href}
									target="_blank"
									rel="noopener noreferrer"
									onClick={props.onStar}
								>
									Star on GitHub
								</a>
							</Button>
						) : (
							<Button
								type="button"
								size="sm"
								disabled={busy}
								onClick={props.onStar}
							>
								Star on GitHub
							</Button>
						)}
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							aria-label="Close"
							className="text-muted-foreground"
							disabled={busy}
							onClick={props.onDismiss}
						>
							<X />
						</Button>
					</span>
				)}
			</div>
		</div>
	);
}
