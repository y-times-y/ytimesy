import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MemoryLoad } from "#/domain/low-memory";
import { LowMemoryCard } from "./low-memory-card";

const GB = 1024 ** 3;
const load: MemoryLoad = {
	level: "warning",
	totalBytes: 16 * GB,
	usedBytes: 14.6 * GB,
	agents: { count: 4, bytes: 1.4 * GB },
	servers: { bytes: 2.8 * GB },
};
const text = (html: string) => html.replace(/<!-- -->/g, "");

describe("the low-memory card", () => {
	it("shows what uses the memory and both ways to start", () => {
		const html = text(
			renderToStaticMarkup(
				<LowMemoryCard load={load} onCloud={() => {}} onRunHere={() => {}} />,
			),
		);
		expect(html).toContain("14.6 of 16 GB");
		expect(html).toContain("4 agents");
		expect(html).toContain("about 360 MB");
		expect(html).toContain("Start in the cloud");
		expect(html).toContain("Run here anyway");
	});

	it("offers no cloud to a project without a repository", () => {
		const html = text(
			renderToStaticMarkup(<LowMemoryCard load={load} onRunHere={() => {}} />),
		);
		expect(html).not.toContain("Start in the cloud");
		expect(html).toContain("The cloud needs this folder on GitHub");
	});
});
