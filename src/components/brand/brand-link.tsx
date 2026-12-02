import type { ReactNode } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";

/**
 * The logo as a link to the home page. In the desktop app it is only a logo:
 * the website's front page is not part of the app, so it goes nowhere.
 */
export function BrandLink({
	children,
	label = "Y times Y home",
}: {
	children: ReactNode;
	label?: string;
}) {
	return (
		<a
			href="/"
			className="brand"
			aria-label={label}
			onClick={(event) => {
				if (desktopBridge()) event.preventDefault();
			}}
		>
			{children}
		</a>
	);
}
