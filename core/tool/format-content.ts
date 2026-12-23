import type { Task, TaskState } from "../state/state.ts";
import type { Op } from "../state/state-reducer.ts";
import { deriveBlocks } from "../state/task-graph.ts";
import { formatActiveForm, formatTaskRefs, sanitizeTerminalText } from "./sanitize.ts";

/**
 * Format a single task as a `[status] #id subject [(activeForm)] [⛓ #dep,…]`
 * line in the `list` tool response.
 */
function formatListLine(t: Task): string {
	const refs = formatTaskRefs(t.blockedBy);
	const block = refs ? ` ⛓ ${refs}` : "";
	const active = formatActiveForm(t);
	const form = active ? ` ${active}` : "";
	return `[${t.status}] #${t.id} ${sanitizeTerminalText(t.subject)}${form}${block}`;
}

/**
 * Multi-line presentation for the `get` action: description, activeForm,
 * blockedBy, blocks, owner.
 */
function formatGetLines(task: Task, state: TaskState): string {
	const blocks = deriveBlocks(state.tasks).get(task.id);
	const blockedByRefs = formatTaskRefs(task.blockedBy, ", ");
	const blocksRefs = formatTaskRefs(blocks, ", ");
	const lines = [`#${task.id} [${task.status}] ${sanitizeTerminalText(task.subject)}`];
	if (task.description) lines.push(`  description: ${sanitizeTerminalText(task.description)}`);
	if (task.activeForm) lines.push(`  activeForm: ${sanitizeTerminalText(task.activeForm)}`);
	if (blockedByRefs) lines.push(`  blockedBy: ${blockedByRefs}`);
	if (blocksRefs) lines.push(`  blocks: ${blocksRefs}`);
	if (task.owner) lines.push(`  owner: ${sanitizeTerminalText(task.owner)}`);
	return lines.join("\n");
}

/**
 * Pure formatter: `(op, state) → string`. Closed switch on `op.kind` —
 * adding a new `Op` variant fails to compile here until a branch is added.
 */
export function formatContent(op: Op, state: TaskState): string {
	switch (op.kind) {
		case "create": {
			// Defensive — each `op.taskIds` entry resolves on the success path.
			const lines = op.taskIds.map((id) => {
				const created = state.tasks.find((x) => x.id === id);
				if (!created) return `Created #${id}`;
				return `Created #${created.id}: ${sanitizeTerminalText(created.subject)} (pending)`;
			});
			const createdIds = new Set(op.taskIds);
			const priorOpen = state.tasks.filter(
				(t) => !createdIds.has(t.id) && (t.status === "pending" || t.status === "in_progress"),
			);
			if (priorOpen.length > 0) {
				lines.push(
					"",
					`Existing open tasks (${priorOpen.length}):`,
					...priorOpen.map(formatListLine),
					"If any are superseded by the new plan, delete them (id/ids) rather than leaving them open.",
				);
			}
			return lines.join("\n");
		}
		case "update": {
			if (!op.changed) {
				return `No change: #${op.id} already matches the requested values (status: ${op.toStatus})`;
			}
			const transition = op.fromStatus !== op.toStatus ? ` (${op.fromStatus} → ${op.toStatus})` : "";
			const head = `Updated #${op.id}${transition}`;
			if (op.toStatus !== "in_progress") return head;
			const otherActive = state.tasks.filter((t) => t.status === "in_progress" && t.id !== op.id);
			if (otherActive.length === 0) return head;
			const activeList = otherActive.map((t) => `#${t.id} ${sanitizeTerminalText(t.subject)}`).join(", ");
			return `${head}\nNote: also in_progress: ${activeList} — complete, revert to pending, or delete if superseded.`;
		}
		case "delete":
			return op.deleted.map((item) => `Deleted #${item.id}: ${sanitizeTerminalText(item.subject)}`).join("\n");
		case "clear":
			return `Cleared ${op.count} tasks`;
		case "list": {
			let view = state.tasks;
			if (!op.includeDeleted) view = view.filter((t) => t.status !== "deleted");
			if (op.statusFilter) view = view.filter((t) => t.status === op.statusFilter);
			return view.length === 0 ? "No tasks" : view.map(formatListLine).join("\n");
		}
		case "get":
			return formatGetLines(op.task, state);
		case "error":
			return `Error: ${op.message}`;
	}
}
