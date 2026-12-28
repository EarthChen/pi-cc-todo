export const DEFAULT_PROMPT_SNIPPET =
	"Plan and track multi-step work (3+ phases/steps) in a live task list; skip 1-2 step requests";

export const DEFAULT_PROMPT_GUIDELINES: string[] = [
	"Proactively call todo(action:'create') for 3+ step work (codebase analysis/research, multi-file fixes, multi-part tasks) — up front if clear, or after brief discovery before fanning out; skip Q&A or 1-2 actions.",
	"Keep active task(s) in_progress (with activeForm) — usually one, or multiple when truly parallel — mark completed right away (updates[] for multi-task switches); finish the final task before replying.",
	"Never mark failed/partial work completed — keep it in_progress with a blocker. When plans change or a route is dropped, delete superseded tasks (id/ids) or clear if replacing all.",
];

/** Number of tool-using turns allowed for initial discovery before a one-shot todo check. */
export const POST_DISCOVERY_NUDGE_TOOL_TURNS = 2;

export const POST_DISCOVERY_NUDGE =
	`<system-reminder>\n` +
	`You have completed initial exploration without creating a todo list. If this work still spans 3+ distinct steps/phases (e.g. multi-module codebase analysis, research, or multi-file fixes), call todo(action:"create") now with concrete milestones before continuing. Skip if you are nearly done.\n` +
	`</system-reminder>`;

export function formatSystemGuidelines(guidelines: readonly string[] = DEFAULT_PROMPT_GUIDELINES): string {
	return `## Todo\n${guidelines.map((line) => `- ${line}`).join("\n")}`;
}
