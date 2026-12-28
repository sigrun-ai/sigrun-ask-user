/**
 * The ask-user extension factory: the agent asks the user structured questions
 * and PARKED-waits for the answer (pi-durable 1.12 signals).
 *
 * There is no in-memory waiter registry any more. The tool parks with its own
 * `api.taskId` stamped on the interaction record, and whichever path settles
 * that record wakes the task; the tool then re-reads the record, which is the
 * only authority on what the human said. That makes the WAIT as durable as the
 * record — a restart resumes it, and a crash no longer needs to be told apart
 * from a cancellation.
 *
 * The factory declares ONE parameter so the loader passes the host in
 * (`factory.length > 0` gates the host argument); a defaulted first parameter
 * would swallow it instead.
 */

import { defineExtension } from "@earendil-works/pi-durable";
import type { SigrunExtensionResult, SigrunHost } from "@sigrun/sigrun/extension";
import { ASK_KIND } from "./card.js";
import { askSection } from "./section.js";
import { createAskTool } from "./tool.js";

/**
 * The ask-user extension: the agent asks the user structured questions
 * through `ask_user_question` and waits for the answer — no timer ever
 * auto-selects an answer; the user answers or declines.
 * The required host parameter keeps the factory at arity one for the loader.
 */
export default function createAskUser(host: SigrunHost): SigrunExtensionResult {
	return {
		extension: defineExtension({
			name: "ask-user",
			tools: [createAskTool({ host })],
			sections: [askSection],
		}),
		interactionKinds: [ASK_KIND],
		interactiveTools: ["ask_user_question"],
	};
}
