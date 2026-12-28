export const DEFAULT_PROMPT_SNIPPET =
	"Plan and track multi-step work (3+ phases/steps) in a live task list; skip 1-2 step requests";

export const DEFAULT_PROMPT_GUIDELINES: string[] = [
	"Proactively call todo(action:'create') BEFORE 3+ step work (multi-file edits, investigate→fix→verify, multi-part requests) — even unasked; skip Q&A or 1-2 quick actions.",
	"Keep active task(s) in_progress (with activeForm) — usually one, or multiple when truly working in parallel — and mark completed when done (use updates[] for multi-task switches; finish the final task before replying).",
	"Never mark failed/partial work completed — keep it in_progress with a blocker. When plans change or a route is dropped, delete superseded tasks (id/ids) or clear if replacing the whole plan.",
];

export function formatSystemGuidelines(guidelines: readonly string[] = DEFAULT_PROMPT_GUIDELINES): string {
	return `## Todo\n${guidelines.map((line) => `- ${line}`).join("\n")}`;
}
