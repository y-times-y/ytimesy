import { Folder, Plus, X } from "lucide-react";
import { type DragEvent, useState } from "react";
import {
	createSidebarGroup,
	placeSidebarNode,
	removeSidebarGroup,
	renameSidebarGroup,
	type SidebarNode,
} from "#/domain/sidebar-groups";

const DRAG = "application/x-ytimesy-sidebar";

type DragItem = { readonly kind: "chat" | "group"; readonly id: string };

export function beginSidebarDrag(
	event: DragEvent,
	kind: DragItem["kind"],
	id: string,
) {
	event.dataTransfer.setData(DRAG, JSON.stringify({ kind, id }));
	event.dataTransfer.setData("text/plain", id);
	event.dataTransfer.effectAllowed = "move";
}

function dragged(event: DragEvent): DragItem | null {
	const raw = event.dataTransfer.getData(DRAG);
	if (!raw) return null;
	try {
		const value = JSON.parse(raw) as { kind?: unknown; id?: unknown };
		if (
			(value.kind === "chat" || value.kind === "group") &&
			typeof value.id === "string"
		)
			return { kind: value.kind, id: value.id };
	} catch {
		return null;
	}
	return null;
}

function allowDrop(event: DragEvent) {
	if (![...event.dataTransfer.types].includes(DRAG)) return;
	event.preventDefault();
	event.dataTransfer.dropEffect = "move";
}

/** Nested groups above the automatic sections. Drag a row here, or onto another row. */
export function SidebarGroups(props: {
	readonly tree: readonly SidebarNode[];
	readonly titles: ReadonlyMap<string, string>;
	readonly selectedId?: string | null;
	readonly onOpen: (id: string) => void;
	readonly onTree: (tree: SidebarNode[]) => void;
}) {
	const [editing, setEditing] = useState<string | null>(null);
	const [over, setOver] = useState<string | null>(null);
	function dropOn(event: DragEvent, parentId: string | null) {
		const item = dragged(event);
		event.preventDefault();
		event.stopPropagation();
		setOver(null);
		if (!item || item.id === parentId) return;
		props.onTree(placeSidebarNode(props.tree, item.id, parentId, item.kind));
	}
	function addGroup() {
		const next = createSidebarGroup(props.tree, "New group");
		props.onTree(next.tree);
		setEditing(next.id);
	}
	if (!props.tree.length) return null;
	return (
		<section
			className="sidebar-y-section"
			data-section="groups"
			aria-label="Groups"
		>
			<div className="sidebar-status-heading sidebar-section-header">
				<h3 className="sidebar-section-title">Groups</h3>
				<div className="sidebar-section-actions">
					<button
						type="button"
						className="sidebar-group-add"
						aria-label="New group"
						title="New group"
						onClick={addGroup}
					>
						<Plus size={14} strokeWidth={1.5} />
					</button>
				</div>
			</div>
			<ul
				className="sidebar-chats"
				onDragOver={allowDrop}
				onDrop={(event) => dropOn(event, null)}
			>
				{props.tree.map((node) => (
					<GroupNode
						key={node.id}
						node={node}
						depth={0}
						titles={props.titles}
						selectedId={props.selectedId}
						editing={editing}
						over={over}
						onOpen={props.onOpen}
						onEdit={setEditing}
						onOver={setOver}
						onDrop={dropOn}
						onRename={(id, name) =>
							props.onTree(renameSidebarGroup(props.tree, id, name))
						}
						onRemove={(id) => props.onTree(removeSidebarGroup(props.tree, id))}
					/>
				))}
			</ul>
		</section>
	);
}

function GroupNode(props: {
	readonly node: SidebarNode;
	readonly depth: number;
	readonly titles: ReadonlyMap<string, string>;
	readonly selectedId?: string | null;
	readonly editing: string | null;
	readonly over: string | null;
	readonly onOpen: (id: string) => void;
	readonly onEdit: (id: string | null) => void;
	readonly onOver: (id: string | null) => void;
	readonly onDrop: (event: DragEvent, parentId: string | null) => void;
	readonly onRename: (id: string, name: string) => void;
	readonly onRemove: (id: string) => void;
}) {
	const { node } = props;
	const pad = { paddingLeft: 8 + props.depth * 14 };
	if (node.kind === "group") {
		const naming = props.editing === node.id;
		return (
			<li className="sidebar-group" data-group-id={node.id}>
				{/* biome-ignore lint/a11y/noStaticElementInteractions: drop target, not a control */}
				<div
					className="sidebar-group-head"
					style={pad}
					data-drop={props.over === node.id ? "true" : undefined}
					draggable
					onDragStart={(event) => beginSidebarDrag(event, "group", node.id)}
					onDragOver={(event) => {
						allowDrop(event);
						props.onOver(node.id);
					}}
					onDragLeave={() => props.onOver(null)}
					onDrop={(event) => props.onDrop(event, node.id)}
				>
					<Folder size={14} strokeWidth={1.5} aria-hidden="true" />
					{naming ? (
						<input
							className="sidebar-chat-edit"
							aria-label="Group name"
							defaultValue={node.name}
							ref={(node) => node?.focus()}
							onBlur={(event) => {
								props.onRename(node.id, event.target.value);
								props.onEdit(null);
							}}
							onKeyDown={(event) => {
								if (event.key === "Enter") event.currentTarget.blur();
								if (event.key === "Escape") props.onEdit(null);
							}}
						/>
					) : (
						<button
							type="button"
							className="sidebar-group-name"
							onDoubleClick={() => props.onEdit(node.id)}
						>
							{node.name}
						</button>
					)}
					<button
						type="button"
						className="sidebar-group-remove"
						aria-label={`Remove ${node.name}`}
						title="Remove group"
						onClick={() => props.onRemove(node.id)}
					>
						<X size={12} strokeWidth={1.5} />
					</button>
				</div>
				{node.children.length ? (
					<ul className="sidebar-chats">
						{node.children.map((child) => (
							<GroupNode
								key={child.id}
								{...props}
								node={child}
								depth={props.depth + 1}
							/>
						))}
					</ul>
				) : null}
			</li>
		);
	}
	const title = props.titles.get(node.id) ?? "Chat";
	return (
		<li
			className="sidebar-chat-row"
			data-chat-id={node.id}
			data-selected={node.id === props.selectedId}
			data-drop={props.over === node.id ? "true" : undefined}
			draggable
			onDragStart={(event) => beginSidebarDrag(event, "chat", node.id)}
			onDragOver={(event) => {
				allowDrop(event);
				props.onOver(node.id);
			}}
			onDragLeave={() => props.onOver(null)}
			onDrop={(event) => props.onDrop(event, node.id)}
		>
			<button
				type="button"
				className="sidebar-chat"
				style={pad}
				onClick={() => props.onOpen(node.id)}
			>
				<span className="sidebar-chat-title" data-control="thread-title">
					{title}
				</span>
			</button>
			{node.children.length ? (
				<ul className="sidebar-chats">
					{node.children.map((child) => (
						<GroupNode
							key={child.id}
							{...props}
							node={child}
							depth={props.depth + 1}
						/>
					))}
				</ul>
			) : null}
		</li>
	);
}
