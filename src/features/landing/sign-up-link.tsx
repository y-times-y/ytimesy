import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

/** The auth route's optional search parameters, all unset. */
export const NO_SEARCH = { error: undefined, redirectTo: undefined };

export function SignUp({
	className,
	icon,
	label,
}: {
	className: string;
	icon?: ReactNode;
	label: string;
}) {
	return (
		<Link
			to="/auth/$path"
			params={{ path: "sign-up" }}
			search={NO_SEARCH}
			className={className}
		>
			{icon}
			{label}
		</Link>
	);
}
