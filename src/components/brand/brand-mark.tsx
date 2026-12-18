/**
 * The Y mark, drawn in the page (the same five paths as public/brand/mark.svg).
 * Each facet is a CSS variable, so a user style or a theme can recolour the
 * logo. An <img> of the file cannot: those fills are painted into the file.
 */
export const BRAND_MARK_PATHS = [
	"M4 8h6v4l6 6 6-6V2h6v13l-9 9v6h-6v-6l-9-9V8Z",
	"m4 15 12 7v8h-3v-6l-9-9Z",
	"m16 22 12-7-9 9v6h-3v-8Z",
	"m4 8 6 4 6 6v4L4 15V8Z",
	"m22 12 6-10v13l-12 7v-4l6-6Z",
] as const;

/** The silhouette Y² traces: the mark's first path. */
export const BRAND_MARK_SILHOUETTE = BRAND_MARK_PATHS[0];

const FACETS = ["--mark-1", "--mark-2", "--mark-3", "--mark-4", "--mark-5"];

export function BrandMark({ size = 28 }: { size?: number }) {
	return (
		<svg
			className="brand-mark"
			width={size}
			height={size}
			viewBox="0 0 32 32"
			aria-hidden="true"
		>
			{BRAND_MARK_PATHS.map((d, index) => (
				<path key={d} d={d} fill={`var(${FACETS[index]})`} />
			))}
		</svg>
	);
}
