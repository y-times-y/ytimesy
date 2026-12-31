import type { ReactNode } from "react";
import { ModelProviderLogo } from "./model-provider-logo";

/** A model named in a reply: its maker's logo before its name, as a file shows its icon. */
export function ModelChip({
	maker,
	children,
}: {
	/** The logo's name (model-mention.ts). */
	maker: string;
	children: ReactNode;
}) {
	return (
		<span className="model-chip">
			<ModelProviderLogo provider={maker} size={12} />
			<span>{children}</span>
		</span>
	);
}
