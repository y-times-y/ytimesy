import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type AgentPanelRow, LEAD_ROW_ID } from "#/domain/agent-panel";
import { KIND_ICONS } from "#/domain/helper-names";
import { AgentPanel } from "./agent-panel";
import { ChatRefreshingContext } from "./chat-refreshing";

const row = (
	id: string,
	status: AgentPanelRow["status"],
	extra: Partial<AgentPanelRow> = {},
): AgentPanelRow => ({
	id,
	name: id,
	kind: "main",
	tag: null,
	icon: KIND_ICONS.main,
	color: "#fff",
	status,
	doing: "",
	queued: 0,
	title: id,
	messageable: false,
	...extra,
});

const text = (html: string) =>
	html
		.replace(/<!-- -->/g, "")
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ");

describe("the agents panel under the composer", () => {
	const lead = row(LEAD_ROW_ID, "working");
	const render = (helpers: AgentPanelRow[], background: AgentPanelRow[] = []) =>
		text(
			renderToStaticMarkup(
				<AgentPanel
					lead={lead}
					helpers={helpers}
					background={background}
					selectedId={LEAD_ROW_ID}
					onSelect={() => undefined}
				/>,
			),
		);

	it("counts Main and its helpers as agents, not background commands", () => {
		const html = render(
			[row("build-1", "working"), row("build-2", "done")],
			[row("cmd-1", "working"), row("cmd-2", "working")],
		);
		expect(html).toContain("3 agents");
		expect(html).toContain("2 working");
		expect(html).not.toContain("5 agents");
		expect(html).toContain("2 background running");
	});

	it("says how many background commands rest when none run", () => {
		const html = render([row("build-1", "done")], [row("cmd-1", "done")]);
		expect(html).toContain("2 agents");
		expect(html).toContain("1 background");
		expect(html).not.toContain("background running");
	});

	it("uses the singular for a lone agent with only a background command", () => {
		const html = render([], [row("cmd-1", "working")]);
		expect(html).toContain("1 agent ");
		expect(html).not.toContain("1 agents");
	});

	it("offers a way back to the folded form", () => {
		const html = render([row("build-1", "working")]);
		expect(html).toContain("Show less");
	});

	it("says it is updating, not how many work, while the chat is refreshing", () => {
		const html = text(
			renderToStaticMarkup(
				<ChatRefreshingContext.Provider value={true}>
					<AgentPanel
						lead={lead}
						helpers={[row("build-1", "working")]}
						background={[row("cmd-1", "working")]}
						selectedId={LEAD_ROW_ID}
						onSelect={() => undefined}
					/>
				</ChatRefreshingContext.Provider>,
			),
		);
		expect(html).toContain("Updating…");
		expect(html).not.toContain("2 working");
		expect(html).not.toContain("background running");
		expect(html).toContain("2 agents");
	});
});

describe("a Stop button for a helper of a chat on this computer", () => {
	const lead = row(LEAD_ROW_ID, "working");
	const markup = (helpers: AgentPanelRow[], stoppable?: ReadonlySet<string>) =>
		renderToStaticMarkup(
			<AgentPanel
				lead={lead}
				helpers={helpers}
				selectedId={LEAD_ROW_ID}
				onSelect={() => undefined}
				{...(stoppable ? { stoppable, onStop: () => undefined } : {})}
			/>,
		);

	it("shows a Stop icon on a working local helper only", () => {
		const html = markup(
			[row("h1", "working"), row("h2", "done"), row("h3", "working")],
			new Set(["h1", "h2"]),
		);
		expect(html).toContain('aria-label="Stop h1"');
		// An icon, not a word.
		expect(html).toContain("lucide-square");
		expect(html).not.toContain(">Stop<");
		expect(html).not.toContain('aria-label="Stop h2"');
		expect(html).not.toContain('aria-label="Stop h3"');
	});

	it("shows no Stop on a helper of a chat the server holds", () => {
		expect(markup([row("h1", "working")])).not.toContain("agent-row-stop");
	});
});
