import { CREATE_TASK_STATUSES, TASK_ACTIONS, TASK_STATUSES, type TaskAction } from "./shared/state/state.ts";
import type { TaskMutationParams } from "./shared/state/task-input.ts";

const id = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const;
const ids = { type: "array", items: id } as const;
const createFields = {
  subject: { type: "string", description: "Short task title." },
  description: { type: "string", description: "Task details." },
  activeForm: { type: "string", description: "Present-continuous label while in progress." },
  blockedBy: { ...ids, description: "Prerequisite IDs that already exist." },
  owner: { type: "string" },
  metadata: { type: "object", additionalProperties: true },
} as const;
const updateFields = {
  subject: createFields.subject,
  description: createFields.description,
  activeForm: createFields.activeForm,
  status: { type: "string", enum: [...TASK_STATUSES] },
  addBlockedBy: ids,
  removeBlockedBy: ids,
  owner: createFields.owner,
  metadata: createFields.metadata,
} as const;

export const inputSchema = {
  type: "object",
  required: ["action"],
  additionalProperties: false,
  properties: {
    action: { type: "string", enum: [...TASK_ACTIONS] },
    ...createFields,
    id,
    ids: { ...ids, minItems: 1, description: "Batch delete task IDs; omit id." },
    status: { type: "string", enum: [...TASK_STATUSES] },
    addBlockedBy: ids,
    removeBlockedBy: ids,
    includeDeleted: { type: "boolean" },
    tasks: {
      type: "array",
      description: "Batch create independent tasks (each defaults to pending, or in_progress to start immediately); omit top-level subject and create fields.",
      minItems: 1,
      items: {
        type: "object",
        required: ["subject"],
        additionalProperties: false,
        properties: {
          ...createFields,
          status: { type: "string", enum: [...CREATE_TASK_STATUSES] },
        },
      },
    },
    updates: {
      type: "array",
      description: "Batch update multiple tasks atomically; omit top-level id and update fields.",
      minItems: 1,
      items: {
        type: "object",
        required: ["id"],
        additionalProperties: false,
        properties: { id, ...updateFields },
      },
    },
  },
} as const;

export type TodoInput = TaskMutationParams & { action: TaskAction };

export const description = `Proactively call todo(action:"create") for work spanning 3+ distinct steps/phases (codebase analysis/research, multi-file fixes, investigate→fix→verify, or multi-part tasks) — up front when steps are clear, or right after brief discovery before fanning out once complexity is clear; skip simple Q&A or 1-2 quick actions. Use subject for one task or tasks[] for a batch. Keep active task(s) in_progress (with activeForm) — usually one, or multiple when genuinely working in parallel — and mark completed immediately when done (use updates[] to transition multiple tasks in one call; always finish the final task before your final reply). Never mark failed/partial work completed — keep it in_progress and add a blocker. When the plan changes or a route is dropped, immediately delete superseded tasks (via id or ids[]) — or clear if replacing the whole plan — rather than leaving them open. Keep completed steps visible until the batch finishes; finished batches auto-retire on the next run. Use list to recover current tasks and get to inspect one task.`;
