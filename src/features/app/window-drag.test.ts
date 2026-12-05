import { expect, it } from "vitest";
import {
	type BarNode,
	installWindowDrag,
	isEmptyBarTarget,
} from "./window-drag";

class Node implements BarNode {
	parentElement: Node | null = null;
	constructor(
		readonly tagName: string,
		private readonly classes: string[] = [],
		private readonly attributes: Record<string, string> = {},
		parent?: Node,
	) {
		this.parentElement = parent ?? null;
	}
	classList = { contains: (name: string) => this.classes.includes(name) };
	getAttribute(name: string) {
		return this.attributes[name] ?? null;
	}
	child(tag: string, classes: string[] = [], attributes = {}) {
		return new Node(tag, classes, attributes, this);
	}
}

const body = new Node("BODY");
const row = body.child("DIV", ["session-title-row"]);
const tabsBar = body.child("ASIDE").child("DIV", ["inspector-toolbar"]);

it("accepts the bar itself and plain wrappers or text inside it", () => {
	expect(isEmptyBarTarget(row)).toBe(true);
	expect(isEmptyBarTarget(row.child("DIV", ["session-title-copy"]))).toBe(true);
	expect(isEmptyBarTarget(row.child("SPAN", ["session-title"]))).toBe(true);
	expect(isEmptyBarTarget(tabsBar)).toBe(true);
	expect(isEmptyBarTarget(tabsBar.child("DIV", ["inspector-tabs"]))).toBe(true);
});

it("ignores controls and anything nested in one", () => {
	for (const control of [
		row.child("BUTTON"),
		row.child("A", [], { href: "/x" }),
		row.child("INPUT"),
		row.child("TEXTAREA"),
		row.child("SELECT"),
		row.child("LABEL"),
		row.child("DIV", [], { role: "tab" }),
		row.child("DIV", [], { role: "menuitem" }),
		row.child("DIV", [], { role: "switch" }),
		row.child("DIV", [], { contenteditable: "true" }),
		row.child("DIV", [], { "data-no-window-drag": "" }),
		tabsBar.child("BUTTON"),
	]) {
		expect(isEmptyBarTarget(control)).toBe(false);
		// An icon inside the control is the control.
		expect(isEmptyBarTarget(control.child("SVG"))).toBe(false);
		expect(isEmptyBarTarget(control.child("SPAN").child("PATH"))).toBe(false);
	}
	// contenteditable="false" is not editable.
	expect(
		isEmptyBarTarget(row.child("DIV", [], { contenteditable: "false" })),
	).toBe(true);
});

it("ignores everything outside the bars", () => {
	expect(isEmptyBarTarget(null)).toBe(false);
	expect(isEmptyBarTarget(body)).toBe(false);
	expect(isEmptyBarTarget(body.child("DIV", ["composer"]))).toBe(false);
});

// ---- install: a fake document -------------------------------------------

type Listener = (event: never) => void;
function fakeDocument(platform: string | null) {
	const listeners = new Map<string, Set<Listener>>();
	const view = fakeTarget();
	const holders: ReturnType<typeof fakeTarget>[] = [];
	function fakeTarget() {
		const own = new Map<string, Set<Listener>>();
		return {
			own,
			captured: [] as number[],
			removed: false,
			addEventListener: (t: string, l: Listener) =>
				own.set(t, (own.get(t) ?? new Set()).add(l)),
			removeEventListener: (t: string, l: Listener) => own.get(t)?.delete(l),
			setAttribute() {},
			style: { cssText: "" },
			setPointerCapture(this: { captured: number[] }, id: number) {
				this.captured.push(id);
			},
			remove(this: { removed: boolean }) {
				this.removed = true;
			},
			fire(type: string) {
				for (const l of [...(own.get(type) ?? [])]) l({} as never);
			},
		};
	}
	const doc = {
		documentElement: {
			getAttribute: (n: string) =>
				n === "data-desktop-platform" ? platform : null,
		},
		defaultView: view,
		body: { appendChild: () => undefined },
		createElement: () => {
			const holder = fakeTarget();
			holders.push(holder);
			return holder;
		},
		addEventListener: (t: string, l: Listener) =>
			listeners.set(t, (listeners.get(t) ?? new Set()).add(l)),
		removeEventListener: (t: string, l: Listener) =>
			listeners.get(t)?.delete(l),
	};
	const dispatch = (type: string, event: object) => {
		for (const l of [...(listeners.get(type) ?? [])]) l(event as never);
	};
	return {
		doc: doc as unknown as Document,
		dispatch,
		view,
		holders,
		listeners,
	};
}

function bridge() {
	const calls: string[] = [];
	return {
		calls,
		startWindowDrag: () => calls.push("start"),
		endWindowDrag: () => calls.push("end"),
		zoomWindow: () => calls.push("zoom"),
	};
}
const press = (target: unknown, extra = {}) => ({
	button: 0,
	defaultPrevented: false,
	pointerId: 7,
	target,
	...extra,
});

it("calls the bridge on a press on empty bar space and ends on release", () => {
	const d = fakeDocument("darwin");
	const b = bridge();
	installWindowDrag(d.doc, b);
	d.dispatch("pointerdown", press(row));
	expect(b.calls).toEqual(["start"]);
	expect(d.holders[0]?.captured).toEqual([7]);
	d.holders[0]?.fire("pointerup");
	expect(b.calls).toEqual(["start", "end"]);
	expect(d.holders[0]?.removed).toBe(true);
	// Ending twice (release on the holder and on the window) tells main once.
	d.view.fire("pointerup");
	expect(b.calls).toEqual(["start", "end"]);
});

it("ends on cancel, lost capture and blur", () => {
	for (const [target, type] of [
		["holder", "pointercancel"],
		["holder", "lostpointercapture"],
		["view", "blur"],
	] as const) {
		const d = fakeDocument("darwin");
		const b = bridge();
		installWindowDrag(d.doc, b);
		d.dispatch("pointerdown", press(tabsBar));
		(target === "holder" ? d.holders[0] : d.view)?.fire(type);
		expect(b.calls).toEqual(["start", "end"]);
	}
});

it("never starts on controls, other buttons, prevented events or outside the bars", () => {
	const d = fakeDocument("darwin");
	const b = bridge();
	installWindowDrag(d.doc, b);
	d.dispatch("pointerdown", press(row.child("BUTTON")));
	d.dispatch("pointerdown", press(row.child("BUTTON").child("SVG")));
	d.dispatch("pointerdown", press(tabsBar.child("BUTTON")));
	d.dispatch("pointerdown", press(row, { button: 2 }));
	d.dispatch("pointerdown", press(row, { button: 1 }));
	d.dispatch("pointerdown", press(row, { defaultPrevented: true }));
	d.dispatch("pointerdown", press(body));
	expect(b.calls).toEqual([]);
	expect(d.holders).toEqual([]);
});

it("double-click on empty space zooms; on a control it does not", () => {
	const d = fakeDocument("darwin");
	const b = bridge();
	installWindowDrag(d.doc, b);
	d.dispatch("dblclick", press(row.child("BUTTON")));
	expect(b.calls).toEqual([]);
	d.dispatch("dblclick", press(row));
	expect(b.calls).toEqual(["zoom"]);
});

it("does nothing outside the macOS app, and stop removes the listeners", () => {
	for (const platform of ["win32", "linux", null]) {
		const d = fakeDocument(platform);
		installWindowDrag(d.doc, bridge());
		expect([...d.listeners.values()].every((set) => set.size === 0)).toBe(true);
	}
	const d = fakeDocument("darwin");
	installWindowDrag(d.doc, {});
	expect(d.listeners.size).toBe(0);
	const b = bridge();
	const stop = installWindowDrag(d.doc, b);
	d.dispatch("pointerdown", press(row));
	stop();
	expect(b.calls).toEqual(["start", "end"]);
	d.dispatch("pointerdown", press(row));
	expect(b.calls).toEqual(["start", "end"]);
});
