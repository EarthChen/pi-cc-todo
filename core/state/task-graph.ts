import type { Task } from "./state.ts";

/**
 * Detect whether `taskId` is part of a cycle in the candidate graph. Ignore
 * deleted tasks and unrelated cycles that may be present in older snapshots.
 */
export function detectCycle(taskId: number, findTask: (id: number) => Task | undefined): boolean {
	const task = findTask(taskId);
	if (!task || task.status === "deleted" || !task.blockedBy?.length) return false;

	const visited = new Set<number>();
	const reachesTarget = (node: number): boolean => {
		if (node === taskId) return true;
		if (visited.has(node)) return false;
		visited.add(node);
		const prerequisite = findTask(node);
		if (prerequisite?.status === "deleted") return false;
		return prerequisite?.blockedBy?.some(reachesTarget) ?? false;
	};

	return task.blockedBy.some(reachesTarget);
}

/**
 * Build the inverse adjacency map for non-deleted tasks: for each prerequisite
 * `T`, which live tasks list `T` in their `blockedBy`. Used for the `get`
 * response's "blocks: #x, #y" line.
 */
export function deriveBlocks(taskList: readonly Task[]): Map<number, number[]> {
	const blocks = new Map<number, number[]>();
	for (const t of taskList) {
		if (t.status === "deleted") continue;
		for (const dep of new Set(t.blockedBy ?? [])) {
			const arr = blocks.get(dep) ?? [];
			arr.push(t.id);
			blocks.set(dep, arr);
		}
	}
	return blocks;
}
