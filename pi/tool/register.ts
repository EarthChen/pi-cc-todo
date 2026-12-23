import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { selectIsBatchCompleted } from "../../core/state/selectors.ts";
import { TOOL_NAME, type TaskAction, type TaskState } from "../../core/state/state.ts";
import { applyTaskMutation, changesState, type Op } from "../../core/state/state-reducer.ts";
import type { TaskMutationParams } from "../../core/state/task-input.ts";
import { formatContent } from "../../core/tool/format-content.ts";
import { loadConfig, validateGuidanceFields } from "../config.ts";
import { STATE_ENTRY_TYPE, type TaskDetails } from "../session/replay.ts";
import { sid, type TodoStore } from "../session/store.ts";
import { renderTodoCall, renderTodoResult } from "../tui/format.ts";
import { prepareTodoArguments } from "./normalize-params.ts";
import { TOOL_LABEL, TodoParamsSchema } from "./types.ts";

export const DEFAULT_PROMPT_SNIPPET =
	"Plan and track multi-step work (3+ phases/steps) in a live task list; skip 1-2 step requests";
export const DEFAULT_PROMPT_GUIDELINES: string[] = [
	"Proactively call todo(action:'create') BEFORE work spanning 3+ distinct steps/phases (multi-file edits, investigate→fix→verify, or multi-part requests) — even unasked; skip Q&A or 1-2 quick actions.",
	"Keep at most one task in_progress (with activeForm) while working, and mark completed immediately when done — always finish the final task before your final reply.",
	"Never mark failed/partial work completed — keep it in_progress and add a blocker. When the plan changes or a route is dropped, immediately delete superseded tasks (or clear if replacing the whole plan).",
];

function buildToolResult(
	action: TaskAction,
	params: TaskMutationParams,
	state: TaskState,
	op: Op,
): { content: Array<{ type: "text"; text: string }>; details: TaskDetails } {
	const text = formatContent(op, state);
	const details: TaskDetails = {
		action,
		params: params as Record<string, unknown>,
		tasks: state.tasks,
		nextId: state.nextId,
		...(op.kind === "error" ? { error: op.message } : {}),
	};
	return { content: [{ type: "text", text }], details };
}

export function registerTodoTool(pi: ExtensionAPI, store: TodoStore): void {
	const guidance = validateGuidanceFields(loadConfig().guidance);
	pi.registerTool({
		name: TOOL_NAME,
		label: TOOL_LABEL,
		description:
			"Manage a live task list for multi-step work (3+ phases/steps; skip 1-2 step requests). Actions: create (subject or tasks[]), update, list, get, delete (id or ids[] for obsolete tasks; finished lists auto-retire), clear.",
		promptSnippet: guidance.promptSnippet ?? DEFAULT_PROMPT_SNIPPET,
		promptGuidelines: guidance.promptGuidelines ?? DEFAULT_PROMPT_GUIDELINES,
		parameters: TodoParamsSchema,
		// Undo a double-encoded tasks[] before Pi validates it (#244 shape).
		prepareArguments: prepareTodoArguments,

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const key = sid(ctx);
			const { state, op } = applyTaskMutation(store.getState(key), params.action, params as TaskMutationParams);
			const toolResult = buildToolResult(params.action, params as TaskMutationParams, state, op);
			if (changesState(op)) {
				// Persist before committing in-memory state so a failed/stale appendEntry
				// never leaves live readers ahead of the session log. Keep this snapshot
				// independent of transient event metadata.
				pi.appendEntry(STATE_ENTRY_TYPE, toolResult.details);
				store.setState(key, state);
			}
			if (op.kind !== "update" || !op.changed || op.fromStatus === op.toStatus) return toolResult;
			return {
				...toolResult,
				details: {
					...toolResult.details,
					piCcTodoTransition: {
						version: 1,
						id: op.id,
						fromStatus: op.fromStatus,
						toStatus: op.toStatus,
						batchCompleted: op.toStatus === "completed" && selectIsBatchCompleted(state),
					},
				},
			};
		},

		// renderCall reflects the FOREGROUND slot, not the calling session's. Pi's
		// `ToolRenderContext` carries no session identity (no sessionManager/sessionId),
		// so this ctx-less hook cannot re-key by caller.
		renderCall(args, theme, _context) {
			return renderTodoCall(args as never, theme, store.getRenderState());
		},

		renderResult(result, _opts, theme, context) {
			return renderTodoResult(result, theme, context?.isError);
		},
	});
}
