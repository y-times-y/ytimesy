import { useEffect, useRef, useState } from "react";

/**
 * What a Super agent does unasked, as it is told to in domain/y-squared.ts:
 * it sends a failed thread again, steers one that is off track, says when one
 * is done, and brings the person what only they can decide.
 */
const FEED = [
	{
		time: "9:02",
		thread: "Rate limits",
		color: "#ff9d6c",
		text: "lost its connection. I sent it back to work.",
	},
	{
		time: "9:20",
		thread: "Billing page",
		color: "#9ad14b",
		text: "was rewriting the wrong file. I steered it back.",
	},
	{
		time: "9:41",
		thread: "Dark mode",
		color: "#7fb2ff",
		text: "is done. The pull request is ready.",
	},
	{
		time: "9:42",
		thread: "Emails",
		color: "#ff8a94",
		text: "needs you: each person's language, or always English?",
	},
];

/** Its messages, arriving one by one the first time they are on screen. */
export function CrewFeed() {
	const box = useRef<HTMLOListElement>(null);
	const [seen, setSeen] = useState(false);
	useEffect(() => {
		if (!box.current) return;
		const watch = new IntersectionObserver(
			([entry]) => {
				if (!entry?.isIntersecting) return;
				watch.disconnect();
				setSeen(true);
			},
			{ threshold: 0.4 },
		);
		watch.observe(box.current);
		return () => watch.disconnect();
	}, []);
	return (
		<div className="crew-chat">
			<p className="crew-from">
				<strong>Super agent</strong>
				<b>BOT</b>
			</p>
			<ol ref={box} className="crew-feed" data-seen={seen || undefined}>
				{FEED.map((item, index) => (
					<li
						key={item.time}
						style={{ animationDelay: `${300 + index * 1100}ms` }}
					>
						<time>{item.time}</time>
						<p>
							<strong style={{ color: item.color }}>{item.thread}</strong>{" "}
							{item.text}
						</p>
					</li>
				))}
			</ol>
		</div>
	);
}
