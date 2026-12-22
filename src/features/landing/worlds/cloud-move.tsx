import { Cloud, Laptop } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MatrixDotLoader } from "#/components/ui/matrix-dot-loader";
import { ThreadMark } from "#/features/workspace/thread-mark";

type Place = "device" | "cloud";

const PLACES = [
	{ id: "device", label: "This computer", icon: Laptop },
	{ id: "cloud", label: "Cloud", icon: Cloud },
] as const;

/**
 * The app's own "This computer / Cloud" toggle, to try: on Cloud the thread
 * moves to a cloud machine, the laptop closes and the work goes on. It moves
 * by itself once, the first time it is on screen.
 */
export function CloudMove() {
	const box = useRef<HTMLDivElement>(null);
	const touched = useRef(false);
	const [place, setPlace] = useState<Place>("device");
	useEffect(() => {
		if (!box.current) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const watch = new IntersectionObserver(
			([entry]) => {
				if (!entry?.isIntersecting) return;
				watch.disconnect();
				timer = setTimeout(() => {
					if (!touched.current) setPlace("cloud");
				}, 1300);
			},
			{ threshold: 0.7 },
		);
		watch.observe(box.current);
		return () => {
			watch.disconnect();
			clearTimeout(timer);
		};
	}, []);
	return (
		<div ref={box} className="move" data-place={place}>
			<div className="move-toggle">
				{PLACES.map(({ id, label, icon: Icon }) => (
					<button
						key={id}
						type="button"
						aria-pressed={place === id}
						onClick={() => {
							touched.current = true;
							setPlace(id);
						}}
					>
						<Icon size={20} strokeWidth={1.75} aria-hidden="true" />
						{label}
					</button>
				))}
			</div>
			<div className="move-places" aria-hidden="true">
				<div className="move-place">
					<div className="move-mac">
						<div className="move-lid" />
						<div className="move-base" />
					</div>
					<p>{place === "cloud" ? "Your Mac, closed" : "Your Mac"}</p>
				</div>
				<div className="move-place">
					<div className="move-cloud">
						<Cloud size={92} strokeWidth={1.1} />
					</div>
					<p>Cloud machine</p>
				</div>
				<div className="move-thread">
					<ThreadMark size={18} />
					<strong>Billing page</strong>
					<span>
						<MatrixDotLoader />
						Working
					</span>
				</div>
			</div>
		</div>
	);
}
