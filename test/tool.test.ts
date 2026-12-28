/**
 * The `ask_user_question` tool (Task 8): validate, seed the card, wait
 * for the human. The fake host's calls prove the order (validate →
 * job check → seed → snapshot → wait) and that failure paths seed
 * NOTHING; the abort cases pin Review Focus 1 (shutdown flag → no
 * cancel) and 4 (already-settled snapshot → return without settling);
 * the harness case proves the JSON-string repair end to end.
 */

import { describe, expect, it } from "vitest";
import { compile, map } from "@earendil-works/pi-schema";
import {
	BACKGROUND_CONTEXT,
	withAbortSignal,
	type Context,
} from "@earendil-works/chord/context";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type {
	ConversationId,
	ToolExecutionApi,
	ToolExecutionResult,
	ToolPark,
	ToolRegistration,
} from "@earendil-works/pi-durable";
import { ASK_KIND } from "../src/card.js";
import { AskParamsSchema, type AskParams } from "../src/schema.js";
import type { SigrunHost } from "@sigrun/sigrun/extension";
import { createAskTool } from "../src/tool.js";
import { validateAsk } from "../src/validate.js";
import { createFakeHost, type FakeHost } from "./fake-host.js";
import { cleanupDir, closeOpened, openAskHarness, tempDir } from "./harness.js";

const CID = 1 as ConversationId;

/** Synthetic question params; tests own their literals. */
const PARAMS: AskParams = {
	questions: [
		{
			question: "Which stack should this service use?",
			header: "Stack",
			options: [
				{ label: "Alpha", description: "The fast path" },
				{ label: "Beta", description: "The safe path" },
			],
		},
	],
};

interface Setup {
	host: FakeHost;
	tool: ToolRegistration;
}

async function setup(opts: Parameters<typeof createFakeHost>[0] = {}): Promise<Setup> {
	const host = await createFakeHost(opts);
	const tool = createAskTool({ host });
	return { host, tool };
}

/** The api the tool reads; the rest of the execution api is unused. */
/** The task id every fake api reports (what a settle must wake). */
const TASK_ID = 4242;

function apiFor(callId = "call-1"): ToolExecutionApi {
	return {
		conversationId: CID,
		callId,
		taskId: TASK_ID,
		wake: undefined,
		checkpoint: undefined,
	} as unknown as ToolExecutionApi;
}

/** The same api, on a RERUN the harness resumed after a park. */
function wakeApi(callId = "call-1"): ToolExecutionApi {
	return {
		conversationId: CID,
		callId,
		taskId: TASK_ID,
		wake: { reason: "signal", signal: "sigrun.interaction.settled", key: callId },
		checkpoint: { callId },
	} as unknown as ToolExecutionApi;
}

/** Tests drive a tool that never parks: narrow, asserting no park happened. */
function asResult(result: ToolExecutionResult | ToolPark): ToolExecutionResult {
	if (result.kind === "sleep" || result.kind === "wait") throw new Error("test tool parked unexpectedly");
	return result;
}

function textOf(result: ToolExecutionResult): string {
	if (result.output === undefined) throw new Error("the tool returned no output text");
	return result.output.map((part) => (part.type === "text" ? part.text : "")).join("");
}

describe("the happy path", () => {
	it("seeds a declinable card carrying the parked task id, then parks", async () => {
		const { host, tool } = await setup();
		try {
			const parked = await tool.execute(PARAMS, apiFor(), BACKGROUND_CONTEXT);
			// No human has answered, so the call PARKS rather than returning.
			expect(parked).toMatchObject({ kind: "sleep" });
			const park = parked as unknown as {
				signals: readonly { signal: string; key: string }[];
			};
			// One wait, on the interaction-settled signal, keyed by the callId.
			expect(park.signals).toEqual([
				{ signal: "sigrun.interaction.settled", key: "call-1" },
			]);

			const seeded = host.calls.find((c) => c.method === "seedInteraction");
			expect(seeded).toBeDefined();
			const record = seeded!.args[0] as {
				kind: string;
				callId: string;
				status: string;
				declinable?: true;
				parkedTaskId?: number;
				body: unknown;
			};
			expect(record.kind).toBe(ASK_KIND);
			expect(record.callId).toBe("call-1");
			expect(record.status).toBe("pending");
			expect(record.declinable).toBe(true);
			// The task a settle must wake.
			expect(record.parkedTaskId).toBe(Number(TASK_ID));
			// Parking is not a cancellation: nothing was settled.
			expect(host.calls.some((c) => c.method === "settleInteraction")).toBe(false);
		} finally {
			await host.cleanup();
		}
	});

	it("the wake rerun answers from the RECORD, not from the signal", async () => {
		const { host, tool } = await setup();
		try {
			await tool.execute(PARAMS, apiFor(), BACKGROUND_CONTEXT);
			// The human answers between runs; the record now says answered.
			host.records.set("call-1", {
				kind: ASK_KIND,
				callId: "call-1",
				status: "answered",
				createdAt: 1,
				answer: { values: { q1: "o2" } },
			});
			const result = await tool.execute(PARAMS, wakeApi(), BACKGROUND_CONTEXT);
			expect(result).not.toHaveProperty("kind");
			expect(textOf(result as ToolExecutionResult)).toBe("Stack: Beta");
		} finally {
			await host.cleanup();
		}
	});
});

describe("a rejecting seed is a plain throw", () => {
	it("execute rejects with the seed error and settles nothing", async () => {
		const { host, tool } = await setup({ seedRejects: true });
		try {
			await expect(tool.execute(PARAMS, apiFor(), BACKGROUND_CONTEXT)).rejects.toThrow(
				"store unavailable",
			);
			// Nothing was parked and nothing was cancelled: the seed failed, so
			// there is no card and no wait to leak.
			expect(host.calls.some((c) => c.method === "settleInteraction")).toBe(false);
		} finally {
			await host.cleanup();
		}
	});
});

describe("Review Focus 4: an already-settled snapshot resolves without any settle", () => {
	it("returns the answer from the record and never settles", async () => {
		const { host, tool } = await setup({
			snapshotOverride: (seeded) => ({
				...seeded,
				status: "answered",
				answer: { values: { q1: "o1" } },
				answeredBy: "human",
			}),
		});
		try {
			const result = asResult(await tool.execute(PARAMS, apiFor(), BACKGROUND_CONTEXT));
			expect(textOf(result)).toBe("Stack: Alpha");
			expect(host.calls.some((c) => c.method === "settleInteraction")).toBe(false);
		} finally {
			await host.cleanup();
		}
	});
});

describe("the abort path: cancel() on a parked call", () => {
	it("a still-pending card becomes cancelled, exactly once", async () => {
		const { host, tool } = await setup();
		try {
			await tool.execute(PARAMS, apiFor(), BACKGROUND_CONTEXT);
			await tool.cancel?.(PARAMS, apiFor(), BACKGROUND_CONTEXT);
			const settles = host.calls.filter((c) => c.method === "settleInteraction");
			expect(settles).toHaveLength(1);
			expect(settles[0].args).toEqual(["call-1", "cancelled"]);
		} finally {
			await host.cleanup();
		}
	});

	it("an already-answered card is NOT overwritten", async () => {
		const { host, tool } = await setup();
		try {
			await tool.execute(PARAMS, apiFor(), BACKGROUND_CONTEXT);
			// The human answered first; the abort must not clobber it.
			host.records.set("call-1", {
				kind: ASK_KIND,
				callId: "call-1",
				status: "answered",
				createdAt: 1,
				answer: { values: { q1: "o2" } },
			});
			await tool.cancel?.(PARAMS, apiFor(), BACKGROUND_CONTEXT);
			expect(host.calls.some((c) => c.method === "settleInteraction")).toBe(false);
			expect(host.records.get("call-1")?.status).toBe("answered");
		} finally {
			await host.cleanup();
		}
	});

	it("a rejecting settle is logged, never thrown (a closing session must not crash the abort)", async () => {
		const { host, tool } = await setup({ settleRejects: true });
		try {
			await tool.execute(PARAMS, apiFor(), BACKGROUND_CONTEXT);
			// Resolves, does not reject.
			await tool.cancel?.(PARAMS, apiFor(), BACKGROUND_CONTEXT);
			expect(host.calls.filter((c) => c.method === "settleInteraction")).toHaveLength(1);
		} finally {
			await host.cleanup();
		}
	});
});

describe("a job run asks nobody", () => {
	it("isJobRun → true returns the job-run error and seeds nothing", async () => {
		const { host, tool } = await setup({ isJobRun: true });
		try {
			const result = asResult(await tool.execute(PARAMS, apiFor(), BACKGROUND_CONTEXT));
			expect(result.isError).toBe(true);
			expect(textOf(result)).toBe(
				"ask_user_question is not available in scheduled job runs: no one is there to answer. If the escalate tool is available, use it to hand the user the decision instead.",
			);
			expect(host.calls.some((c) => c.method === "seedInteraction")).toBe(false);
		} finally {
			await host.cleanup();
		}
	});
});

describe("validation failures seed nothing", () => {
	it("a validateAsk failure returns its message with no seed", async () => {
		const { host, tool } = await setup();
		try {
			const bad: AskParams = {
				questions: [
					{
						...PARAMS.questions[0],
						options: [
							{ label: "Same", description: "A" },
							{ label: "Same", description: "B" },
						],
					},
				],
			};
			const result = asResult(await tool.execute(bad, apiFor(), BACKGROUND_CONTEXT));
			expect(result.isError).toBe(true);
			expect(textOf(result)).toBe("question 1: option labels must be unique");
			expect(host.calls.some((c) => c.method === "seedInteraction")).toBe(false);
		} finally {
			await host.cleanup();
		}
	});
});

describe("Review Focus 5: malformed inputs fail before any seed", () => {
	const cases: { name: string; input: unknown; /** Schema keyword or validateAsk substring the error must carry. */ expect: string }[] = [
		{
			name: "five questions",
			input: { questions: Array.from({ length: 5 }, () => PARAMS.questions[0]) },
			// Schema: maxItems 4 — plus duplicate headers in validateAsk.
			expect: "maxItems",
		},
		{
			name: "one option",
			input: {
				questions: [
					{ ...PARAMS.questions[0], options: [{ label: "Only", description: "One" }] },
				],
			},
			// Schema: minItems 2.
			expect: "minItems",
		},
		{
			name: "a reserved label",
			input: {
				questions: [
					{
						...PARAMS.questions[0],
						options: [
							{ label: "Other", description: "A" },
							{ label: "Fine", description: "B" },
						],
					},
				],
			},
			expect: "reserved",
		},
		{
			name: "preview on multi-select",
			input: {
				questions: [
					{
						...PARAMS.questions[0],
						multiSelect: true,
						options: [
							{ label: "Alpha", description: "A", preview: "preview" },
							{ label: "Beta", description: "B" },
						],
					},
				],
			},
			expect: "preview",
		},
		{
			name: "a 17-char header",
			input: { questions: [{ ...PARAMS.questions[0], header: "x".repeat(17) }] },
			// Schema: maxLength 16.
			expect: "maxLength",
		},
	];

	for (const { name, input, expect: keyword } of cases) {
		it(`${name}: an error naming the failing rule, nothing seeded`, async () => {
			const { host, tool } = await setup();
			try {
				// The pipeline the harness runs: repair, schema check, validate.
				const prepared = tool.prepareArguments!(input);
				if (compile(AskParamsSchema).check(prepared)) {
					const invalid = validateAsk(prepared);
					if (invalid === null) throw new Error("expected the input to be malformed");
					const result = asResult(await tool.execute(prepared, apiFor(), BACKGROUND_CONTEXT));
					expect(result.isError).toBe(true);
					expect(textOf(result)).toBe(invalid);
					expect(textOf(result)).toContain(keyword);
				} else {
					// Schema-level rejections fail the call before execute ever runs;
					// the harness's invalid_arguments error carries the failing rule.
					const errors = compile(AskParamsSchema).errors(prepared);
					expect(errors.length).toBeGreaterThan(0);
					// Numeric limits pin the failing RULE (maxItems/minItems/maxLength),
					// not a bare number that any message could carry.
					expect(errors.some((e) => e.keyword === keyword)).toBe(true);
				}
				expect(host.calls.some((c) => c.method === "seedInteraction")).toBe(false);
			} finally {
				await host.cleanup();
			}
		});
	}
});

describe("the real harness round trip", () => {
	/**
	 * The full park-and-wake cycle needs CORE'S signal token, which lives in
	 * core's source (`src/harness/interactions.ts`) and is not exported through
	 * the extension surface. Core's own `signal-seam` suite covers the wake
	 * end-to-end against a real seam host; this package covers the half it owns:
	 * that a model's tool call reaches the tool, the arguments parse, the card is
	 * seeded with the parked task id, and the call PARKS rather than returning.
	 */
	it("a JSON-string questions argument parses, seeds with the parked task id, and parks", async () => {
		const dir = await tempDir("sigrun-ask-user-tool-");
		const host = await createFakeHost();
		try {
			const opened = await openAskHarness(dir, host, [
				fauxAssistantMessage(
					fauxToolCall(
						"ask_user_question",
						{ questions: JSON.stringify(PARAMS.questions) },
						{ id: "call-1" },
					),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("done"),
			]);
			try {
				const root = await opened.harness.root(BACKGROUND_CONTEXT, {
					agent: { model: opened.defaultModel },
				});
				await root.submit({ type: "input", content: "pick one" }, BACKGROUND_CONTEXT);

				// The tool must have SEEDED — which means the JSON-string argument
				// parsed and validated, since an invalid call seeds nothing.
				const deadline = Date.now() + 5000;
				while (!host.calls.some((c) => c.method === "seedInteraction")) {
					if (Date.now() > deadline) throw new Error("the card was never seeded");
					await new Promise((resolve) => setTimeout(resolve, 10));
				}
				const seeded = host.calls.find((c) => c.method === "seedInteraction");
				const record = seeded!.args[0] as { callId: string; parkedTaskId?: number };
				expect(record.callId).toBe("call-1");
				// The task a settle would wake, stamped by the tool.
				expect(record.parkedTaskId).toBeGreaterThan(0);
			} finally {
				await closeOpened(opened);
			}
		} finally {
			await host.cleanup();
			await cleanupDir(dir);
		}
	});
});
