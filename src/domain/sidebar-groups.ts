/**
 * The person's arrangement of the left sidebar: nested groups, and chats
 * (a thread or a Super agent) nested under a group or under another chat.
 * Anything not in the tree stays in its own section, in the app's order.
 */

export const SIDEBAR_GROUPS_KEY = "ytimesy-sidebar-groups";
/** A chat under a chat under a group is deep enough. */
export const SIDEBAR_GROUP_DEPTH = 4;
const NAME_LIMIT = 80;

export type SidebarNode =
	| {
			readonly kind: "group";
			readonly id: string;
			readonly name: string;
			readonly children: readonly SidebarNode[];
	  }
	| {
			readonly kind: "chat";
			readonly id: string;
			readonly children: readonly SidebarNode[];
	  };

export function parseSidebarGroups(raw: string | null): SidebarNode[] {
	if (!raw) return [];
	try {
		const value = JSON.parse(raw) as unknown;
		return Array.isArray(value)
			? value.flatMap((node) => readNode(node, 1))
			: [];
	} catch {
		return [];
	}
}

export function sidebarGroupsValue(nodes: readonly SidebarNode[]) {
	return JSON.stringify(nodes);
}

/** Chat ids the tree holds, so those rows leave the automatic sections. */
export function placedChatIds(nodes: readonly SidebarNode[]) {
	const ids = new Set<string>();
	const walk = (list: readonly SidebarNode[]) => {
		for (const node of list) {
			if (node.kind === "chat") ids.add(node.id);
			walk(node.children);
		}
	};
	walk(nodes);
	return ids;
}

export function createSidebarGroup(
	nodes: readonly SidebarNode[],
	name: string,
	id = newGroupId(),
) {
	const group: SidebarNode = {
		kind: "group",
		id,
		name: cleanName(name) || "New group",
		children: [],
	};
	return { tree: [...nodes, group], id };
}

export function renameSidebarGroup(
	nodes: readonly SidebarNode[],
	id: string,
	name: string,
): SidebarNode[] {
	const next = cleanName(name);
	if (!next) return [...nodes];
	return mapNodes(nodes, (node) =>
		node.kind === "group" && node.id === id ? { ...node, name: next } : node,
	);
}

/** Removes a group. Its children take its place. */
export function removeSidebarGroup(
	nodes: readonly SidebarNode[],
	id: string,
): SidebarNode[] {
	const next: SidebarNode[] = [];
	for (const node of nodes) {
		if (node.kind === "group" && node.id === id) {
			next.push(...node.children);
			continue;
		}
		next.push(
			node.children.length
				? { ...node, children: removeSidebarGroup(node.children, id) }
				: node,
		);
	}
	return next;
}

/**
 * Moves a chat or a group under `parentId`. A null parent takes a group back
 * to the top, and takes a chat out of the tree (it returns to its section).
 * Refuses a drop into itself, a missing parent, or a nest past the depth.
 */
export function placeSidebarNode(
	nodes: readonly SidebarNode[],
	movingId: string,
	parentId: string | null,
	kind: "chat" | "group",
): SidebarNode[] {
	const { tree, moved } = detach(nodes, movingId, parentId === null);
	const moving: SidebarNode = moved ?? {
		kind,
		id: movingId,
		children: [],
		...(kind === "group" ? { name: "New group" } : {}),
	};
	if (parentId === null) {
		// A chat dropped back on its section leaves the tree. What was nested
		// under it stays where the chat was. A group goes back to the top.
		if (moving.kind === "chat") return tree;
		return [...tree, moving];
	}
	if (contains(moving, parentId)) return [...nodes];
	const inserted = insert(tree, parentId, moving, 1);
	return inserted ?? [...nodes];
}

function readNode(value: unknown, depth: number): SidebarNode[] {
	if (depth > SIDEBAR_GROUP_DEPTH || !value || typeof value !== "object")
		return [];
	const node = value as {
		kind?: unknown;
		id?: unknown;
		name?: unknown;
		children?: unknown;
	};
	if (typeof node.id !== "string" || !node.id || node.id.length > 80) return [];
	const children = Array.isArray(node.children)
		? node.children.flatMap((child) => readNode(child, depth + 1))
		: [];
	if (node.kind === "group")
		return [
			{
				kind: "group",
				id: node.id,
				name:
					cleanName(typeof node.name === "string" ? node.name : "") || "Group",
				children,
			},
		];
	if (node.kind === "chat") return [{ kind: "chat", id: node.id, children }];
	return [];
}

function cleanName(name: string) {
	return name.replace(/\s+/g, " ").trim().slice(0, NAME_LIMIT);
}

function newGroupId() {
	return `g-${Math.random().toString(36).slice(2, 10)}`;
}

function mapNodes(
	nodes: readonly SidebarNode[],
	visit: (node: SidebarNode) => SidebarNode,
): SidebarNode[] {
	return nodes.map((node) =>
		visit({
			...node,
			children: node.children.length
				? mapNodes(node.children, visit)
				: node.children,
		}),
	);
}

function contains(node: SidebarNode, id: string): boolean {
	return node.id === id || node.children.some((child) => contains(child, id));
}

function detach(
	nodes: readonly SidebarNode[],
	id: string,
	promote: boolean,
): { tree: SidebarNode[]; moved: SidebarNode | null } {
	const tree: SidebarNode[] = [];
	let moved: SidebarNode | null = null;
	for (const node of nodes) {
		if (node.id === id) {
			moved = promote ? { ...node, children: [] } : node;
			if (promote) tree.push(...node.children);
			continue;
		}
		if (!node.children.length) {
			tree.push(node);
			continue;
		}
		const inner = detach(node.children, id, promote);
		if (inner.moved) moved = inner.moved;
		tree.push({ ...node, children: inner.tree });
	}
	return { tree, moved };
}

function insert(
	nodes: readonly SidebarNode[],
	parentId: string,
	child: SidebarNode,
	depth: number,
): SidebarNode[] | null {
	if (depth >= SIDEBAR_GROUP_DEPTH) return null;
	let placed = false;
	const next = nodes.map((node) => {
		if (node.id === parentId) {
			placed = true;
			return { ...node, children: [...node.children, child] };
		}
		if (!node.children.length) return node;
		const inner = insert(node.children, parentId, child, depth + 1);
		if (!inner) return node;
		placed = true;
		return { ...node, children: inner };
	});
	if (!placed) return null;
	// A failed deeper insert still returns the same nodes and placed stays false
	// only when nothing matched. When a child insert returns null, placed is
	// unchanged, so a parent match above still wins. A null from a too-deep
	// parent match returns null for that branch and does not set placed.
	return next.some((node, index) => node !== nodes[index]) ? next : null;
}
