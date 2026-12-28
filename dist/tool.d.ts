/**
 * The `ask_user_question` tool (spec §7.3–7.5): validate, seed the card, and
 * PARK until a human settles it — no timer anywhere, the user answers or
 * declines, never a timeout.
 *
 * WHY A PARK (pi-durable 1.12 signals). The wait used to be an in-memory
 * `Waiters` map keyed by callId, resolved by the `interactionSettled` lifecycle
 * event. That made the RECORD durable but the WAIT ephemeral: a restart dropped
 * every waiter, which is why the tool needed `waiters.shuttingDown` to tell a
 * clean shutdown (leave the record pending so the rerun re-seeds it) from a real
 * cancellation (settle it `cancelled`). A crash could not be told from either.
 *
 * Now `execute()` returns a `sleep` park carrying `api.taskId` in its
 * checkpoint, and the record carries that same id as `parkedTaskId`. Whoever
 * settles the record — the answer route, the decline route, an extension —
 * delivers the interaction-settled signal to that task, and the parked call
 * runs again. A parked call holds NO invocation, so a question awaiting a human
 * does not hold a process open, and the wait survives a restart because the
 * task and the record both do.
 *
 * THE RECORD IS AUTHORITATIVE, ALWAYS. A signal says "look again", not "here is
 * the answer": every run re-reads the record and answers from it. A signal lost
 * in a crash, a duplicate delivery, or an answer that landed before the park was
 * recorded all reach the same correct outcome, because none of them can change
 * what the record says.
 *
 * ORDER (load-bearing):
 *
 * 1. `validateAsk` — an uncardable call is a tool error with nothing seeded, so
 *    the model can fix the call instead of the user answering a broken card.
 * 2. `jobs.isJobRun` — a scheduled job has nobody to ask; error BEFORE seeding
 *    so no orphan card lingers.
 * 3. `seedInteraction` with `parkedTaskId: api.taskId` — idempotent per callId,
 *    so a rerun after a restart re-reads the same PENDING record instead of
 *    duplicating the card, and re-stamps the id for the task that now waits.
 * 4. `snapshotInteraction` once after seeding: an answer that committed while
 *    this call had no waiter (the process was down, or the human answered within
 *    the same tick) is taken from the record, and no park happens at all.
 * 5. Otherwise park on the record's callId.
 * 6. On abort: a settled record's answer or decline WON the race and stands;
 *    only a still-pending record is settled `cancelled`, and the original abort
 *    error rethrows.
 */
import { type ToolRegistration } from "@earendil-works/pi-durable";
import type { SigrunHost } from "@sigrun/sigrun/extension";
import { AskParamsSchema } from "./schema.js";
/** The tool description the model sees. */
export declare const ASK_TOOL_DESCRIPTION = "Ask the user 1-4 structured questions and wait for the answers. Each question has 2-4 options; the user can also answer in their own words or decline. Use it when a decision belongs to the user and guessing would risk rework.";
export declare function createAskTool(deps: {
    host: SigrunHost;
}): ToolRegistration<typeof AskParamsSchema>;
