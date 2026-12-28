/**
 * The extension factory (Task 9): arity one so the loader passes the
 * host in; the result carries exactly the declared seam fields; the
 * lifecycle handlers drive the shared {@link Waiters}.
 */

import { describe, expect, it } from "vitest";
import type {
	ConversationId,
	ToolExecutionApi,
	ToolExecutionResult,
	ToolPark,
} from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { ExtensionLifecyclePayload } from "@sigrun/sigrun/extension";
import { ASK_KIND } from "../src/card.js";
import createAskUser from "../src/index.js";
import { createFakeHost } from "./fake-host.js";

const CID = 1 as ConversationId;

/** The minimal api the tool's execute body reads. */
function apiFor(callId: string): ToolExecutionApi {
	return { conversationId: CID, callId } as unknown as ToolExecutionApi;
}

const PARAMS = {
	questions: [
		{
			question: "Pick one?",
			header: "Pick",
			options: [
				{ label: "Alpha", description: "A" },
				{ label: "Beta", description: "B" },
			],
		},
	],
};

/** Tests drive a tool that never parks: narrow, asserting no park happened. */
function asResult(result: ToolExecutionResult | ToolPark): ToolExecutionResult {
	if (result.kind === "sleep" || result.kind === "wait") throw new Error("test tool parked unexpectedly");
	return result;
}

function textOf(result: ToolExecutionResult): string {
	if (result.output === undefined) throw new Error("the tool returned no output text");
	return result.output.map((part) => (part.type === "text" ? part.text : "")).join("");
}

describe("createAskUser", () => {
	it("declares exactly one parameter (the loader passes the host only when factory.length > 0)", () => {
		expect(createAskUser.length).toBe(1);
	});

	it("returns exactly the extension, interaction kinds, and interactive tools", async () => {
		const host = await createFakeHost();
		try {
			const result = createAskUser(host);
			// NO lifecycle handlers: the wait is a park the host wakes, so there
			// is nothing left for the extension to route or flag on shutdown.
			expect(Object.keys(result).sort()).toEqual(
				["extension", "interactionKinds", "interactiveTools"].sort(),
			);
			if (result.extension === undefined) throw new Error("extension missing");
			expect(result.extension.name).toBe("ask-user");
			expect(result.interactionKinds).toEqual([ASK_KIND]);
			expect(result.interactiveTools).toEqual(["ask_user_question"]);
			expect(result.interactionSettled).toBeUndefined();
			expect(result.harnessShutdown).toBeUndefined();
		} finally {
			await host.cleanup();
		}
	});

	it("the extension registers the ask_user_question tool and the prompt section", async () => {
		const host = await createFakeHost();
		try {
			const result = createAskUser(host);
			if (result.extension === undefined) throw new Error("extension missing");
			const toolNames = (result.extension.tools ?? []).map((tool) => tool.name);
			expect(toolNames).toEqual(["ask_user_question"]);
			expect((result.extension.sections ?? []).length).toBe(1);
		} finally {
			await host.cleanup();
		}
	});

});
