import type { ReactNode } from "react";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "#/components/ui/tooltip";

/**
 * A short "Details" link whose tooltip carries the long text, so a row stays
 * one line. The tooltip opens above the dialogs (z-[300]).
 */
export function DetailsTip(props: { readonly children: ReactNode }) {
	return (
		<TooltipProvider>
			<Tooltip>
				<TooltipTrigger asChild>
					<button
						type="button"
						className="w-fit text-left text-muted-foreground underline decoration-dotted underline-offset-2"
					>
						Details
					</button>
				</TooltipTrigger>
				<TooltipContent
					side="bottom"
					align="start"
					sideOffset={6}
					collisionPadding={16}
					className="z-[300] max-w-xs leading-snug"
				>
					{props.children}
				</TooltipContent>
			</Tooltip>
		</TooltipProvider>
	);
}
