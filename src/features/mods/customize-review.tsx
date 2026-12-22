import { Blocks, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import { desktopBridge } from "#/domain/desktop-bridge";
import type { CustomizeReview } from "#/domain/mods-self-check";

/**
 * The end of a Customize turn that changed something: the window before and
 * after, with Keep and Undo. Closing it keeps the change; Undo is one click.
 * When the change went back by itself, it says so and why.
 */
export function CustomizeReviewCard() {
	const [review, setReview] = useState<CustomizeReview | null>(null);
	const [undoing, setUndoing] = useState(false);
	useEffect(() => {
		const mods = desktopBridge()?.mods;
		if (!mods?.onReview) return;
		return mods.onReview(setReview);
	}, []);
	if (!review) return null;
	const undo = async () => {
		setUndoing(true);
		const result = await desktopBridge()
			?.mods?.undo()
			.catch(() => null);
		setUndoing(false);
		if (!result) toast.error("Could not undo.");
		setReview(null);
	};
	return (
		<CustomizeReviewView
			review={review}
			undoing={undoing}
			onUndo={() => void undo()}
			onClose={() => setReview(null)}
		/>
	);
}

export function CustomizeReviewView({
	review,
	undoing,
	onUndo,
	onClose,
}: {
	readonly review: CustomizeReview;
	readonly undoing: boolean;
	readonly onUndo: () => void;
	readonly onClose: () => void;
}) {
	const reverted = review.outcome === "reverted";
	const why = review.problems.join("\n");
	const picture = (label: string, data: string | null) =>
		data ? (
			<figure className="mods-review-shot">
				<img src={`data:image/jpeg;base64,${data}`} alt={label} />
				<figcaption>{label}</figcaption>
			</figure>
		) : null;
	return (
		<section
			className="mods-review"
			data-mods="review"
			data-outcome={review.outcome}
			aria-label="Your change"
		>
			<header className="mods-review-head">
				<span className="mods-review-title" title={reverted ? why : undefined}>
					{reverted
						? `Put back: ${review.problems[0] ?? "the change broke the app."}`
						: "Change applied."}
				</span>
				<button
					type="button"
					className="mods-review-close"
					aria-label="Close and keep"
					title="Close (keeps the change)"
					onClick={onClose}
				>
					<X size={14} strokeWidth={1.5} />
				</button>
			</header>
			{(review.plugins ?? []).map((plugin) => (
				<div className="mods-review-plugin" key={plugin.name}>
					<Blocks size={16} strokeWidth={1.5} aria-hidden="true" />
					<span>{plugin.name}</span>
					<span className="mods-review-kind">Plugin {plugin.change}</span>
				</div>
			))}
			{review.before || review.after ? (
				<div className="mods-review-shots">
					{picture("Before", review.before)}
					{picture(reverted ? "Your change (not kept)" : "After", review.after)}
				</div>
			) : null}
			{reverted ? null : (
				<div className="mods-review-actions">
					<Button
						type="button"
						size="sm"
						variant="ghost"
						data-mods="review-undo"
						disabled={undoing}
						onClick={onUndo}
					>
						Undo
					</Button>
					<Button
						type="button"
						size="sm"
						data-mods="review-keep"
						onClick={onClose}
					>
						Keep
					</Button>
				</div>
			)}
		</section>
	);
}
