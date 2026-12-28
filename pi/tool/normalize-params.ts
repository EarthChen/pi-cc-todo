import type { TodoParams } from "./types.ts";

/**
 * Pi's `prepareArguments` hook: undo double-encoded `tasks[]`, `updates[]`, or
 * `ids[]` before schema validation. Some tool-call parsers (vLLM/LiteLLM-served
 * GLM/Qwen-class models) emit nested structures as JSON strings — the array
 * itself, or its items — the same shape rpiv-ask-user-question decodes for
 * `questions` (#244). Only a string at an array/object position is decoded, and
 * only when it parses to the expected shape; anything else is passed through
 * untouched so validation still reports the real problem. Well-formed arguments
 * are returned as-is.
 */
export function prepareTodoArguments(args: unknown): TodoParams {
	if (!isRecord(args)) return args as TodoParams;
	const tasks = args.tasks !== undefined ? decodeObjectArray(args.tasks) : args.tasks;
	const updates = args.updates !== undefined ? decodeObjectArray(args.updates) : args.updates;
	const ids = args.ids !== undefined ? decodeArray(args.ids) : args.ids;
	if (tasks === args.tasks && updates === args.updates && ids === args.ids) return args as TodoParams;
	return {
		...args,
		...(args.tasks !== undefined ? { tasks } : {}),
		...(args.updates !== undefined ? { updates } : {}),
		...(args.ids !== undefined ? { ids } : {}),
	} as unknown as TodoParams;
}

function decodeObjectArray(value: unknown): unknown {
	const list = decodeArray(value);
	if (!Array.isArray(list)) return value;
	const decoded = list.map(decodeObject);
	if (list === value && decoded.every((item, i) => item === list[i])) return value;
	return decoded;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A JSON string holding an array → that array; anything else unchanged. */
function decodeArray(value: unknown): unknown {
	const parsed = typeof value === "string" ? parseJson(value) : value;
	return Array.isArray(parsed) ? parsed : value;
}

/** A JSON string holding an object → that object; anything else unchanged. */
function decodeObject(value: unknown): unknown {
	const parsed = typeof value === "string" ? parseJson(value) : value;
	return isRecord(parsed) ? parsed : value;
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}
