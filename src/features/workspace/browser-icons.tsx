import type { ReactNode } from "react";

/**
 * The Browser tab's toolbar icons: Lucide's own shapes (24 px grid, 1.5
 * stroke, round caps and joins), drawn here so this lazy panel adds no
 * icon module to the first load's shared chunks.
 */
function Icon({
	size = 16,
	children,
	...rest
}: { size?: number; children: ReactNode } & React.SVGProps<SVGSVGElement>) {
	return (
		<svg
			xmlns="http://www.w3.org/2000/svg"
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.5}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			{...rest}
		>
			{children}
		</svg>
	);
}

type IconProps = { size?: number } & React.SVGProps<SVGSVGElement>;

export const ArrowLeft = (props: IconProps) => (
	<Icon {...props}>
		<path d="m12 19-7-7 7-7" />
		<path d="M19 12H5" />
	</Icon>
);

export const ArrowRight = (props: IconProps) => (
	<Icon {...props}>
		<path d="M5 12h14" />
		<path d="m12 5 7 7-7 7" />
	</Icon>
);

export const RotateCw = (props: IconProps) => (
	<Icon {...props}>
		<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
		<path d="M21 3v5h-5" />
	</Icon>
);

export const Ellipsis = (props: IconProps) => (
	<Icon {...props}>
		<circle cx="12" cy="12" r="1" />
		<circle cx="19" cy="12" r="1" />
		<circle cx="5" cy="12" r="1" />
	</Icon>
);

export const Hand = (props: IconProps) => (
	<Icon {...props}>
		<path d="M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2" />
		<path d="M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2" />
		<path d="M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8" />
		<path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
	</Icon>
);

export const Square = (props: IconProps) => (
	<Icon {...props}>
		<rect width="18" height="18" x="3" y="3" rx="2" />
	</Icon>
);
