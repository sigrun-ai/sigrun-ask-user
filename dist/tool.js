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
import { withoutAbortSignal } from "@earendil-works/chord/context";
import { defineTool, } from "@earendil-works/pi-durable";
import { ASK_KIND, buildCard } from "./card.js";
import { formatResult } from "./result.js";
import { AskParamsSchema, prepareAskArguments } from "./schema.js";
import { validateAsk } from "./validate.js";
/** A stored record folded into the waiter's `Settled` shape. */
function settledOfRecord(record) {
    switch (record.status) {
        case "answered":
            return { status: "answered", values: { ...(record.answer?.values ?? {}) } };
        case "skipped":
            return {
                status: "skipped",
                ...(record.declinedVia !== undefined ? { declinedVia: record.declinedVia } : {}),
            };
        case "expired":
        case "cancelled":
            return { status: record.status };
        default:
            throw new Error("pending is not settled");
    }
}
/** The job-run refusal (verbatim; spec §7.5). */
const JOB_RUN_TEXT = "ask_user_question is not available in scheduled job runs: no one is there to answer. If the escalate tool is available, use it to hand the user the decision instead.";
/** The tool description the model sees. */
export const ASK_TOOL_DESCRIPTION = "Ask the user 1-4 structured questions and wait for the answers. Each question has 2-4 options; the user can also answer in their own words or decline. Use it when a decision belongs to the user and guessing would risk rework.";
/** One sentence, `isError`, no seed. */
function errorResult(message) {
    return { output: [{ type: "text", text: message }], isError: true };
}
export function createAskTool(deps) {
    const { host } = deps;
    /** Fold a settled record into the result shape. */
    function settledOf(record) {
        return settledOfRecord(record);
    }
    async function executeBody(args, api, context) {
        /**
         * Re-read the record, without the abort signal: the wake may arrive as
         * the run is being torn down, and the record's state is still the truth.
         */
        const readRecord = async () => await host
            .snapshotInteraction(api.conversationId, api.callId, withoutAbortSignal(context))
            .catch(() => undefined);
        const finish = (settled) => {
            const result = formatResult(args, settled);
            return {
                output: [{ type: "text", text: result.output }],
                // SAFETY: AskDetails is built here from schema-typed fields only
                // (strings/arrays), hence JSON; its interface lacks an index
                // signature, so it is not structurally a JsonValue.
                details: result.details,
                ...(result.isError ? { isError: true } : {}),
            };
        };
        const invalid = validateAsk(args);
        if (invalid !== null)
            return errorResult(invalid);
        if (await host.jobs.isJobRun(api.conversationId, context)) {
            return errorResult(JOB_RUN_TEXT);
        }
        // The wake path: a run that has a wake reason is a PARKED call resumed.
        // The record says what happened; the signal only said to look.
        if (api.wake !== undefined) {
            const record = await readRecord();
            if (record === undefined) {
                return errorResult("ask_user_question: the question's card is gone; it was probably withdrawn.");
            }
            if (record.status === "pending") {
                // A wake that finds the record still pending is a delivery that
                // carried no settle (a duplicate, or a delivery that raced). Park
                // again rather than answering from nothing.
                return park(api, args);
            }
            return finish(settledOf(record));
        }
        await host.seedInteraction(api.conversationId, {
            kind: ASK_KIND,
            callId: api.callId,
            status: "pending",
            createdAt: Date.now(),
            declinable: true,
            // The task a settle must wake. Stamped on every seed, so a rerun
            // after a restart points the record at the NEW task.
            parkedTaskId: Number(api.taskId),
            // SAFETY: AskParams is static-schema JSON by construction (validated
            // by the harness), but its interface carries no index signature.
            details: args,
            body: buildCard(args),
        }, context);
        // An answer that landed before we parked — the human was fast, or the
        // process was down and the rerun is picking it up — needs no wait at all.
        const seeded = await readRecord();
        if (seeded !== undefined && seeded.status !== "pending") {
            return finish(settledOf(seeded));
        }
        return park(api, args);
    }
    /** Park on this question's callId, carrying what a wake needs to resume. */
    function park(api, args) {
        return {
            kind: "sleep",
            signals: [host.signals.interactionKey(api.callId)],
            checkpoint: { callId: api.callId, questions: args.questions.length },
        };
    }
    return defineTool({
        name: "ask_user_question",
        description: ASK_TOOL_DESCRIPTION,
        // Model-only: a code-mode script calling this would block a run no
        // human watches (and its result is never recorded for replay).
        callers: ["model"],
        // Safe to rerun after a restart: the seed is idempotent per callId, and
        // every run reads the RECORD, so an answer given while down is picked up
        // and no duplicate card is created.
        replay: "safe",
        parameters: AskParamsSchema,
        prepareArguments: prepareAskArguments,
        execute: async (args, api, context) => {
            return await executeBody(args, api, context);
        },
        /**
         * The abort path for a PARKED call. pi-durable calls this when the call's
         * external work must be cleaned up (the run was aborted, or the task was
         * cancelled while sleeping), so it is where a still-pending card becomes
         * `cancelled`.
         *
         * The record is re-read FIRST: a non-pending record means the human's
         * answer or decline won the race and stands. Only a still-pending record
         * is settled — so this can never overwrite an answer. A settle failure is
         * logged rather than thrown: the call is already ending, and a closing
         * session rejecting the commit must not turn a cancellation into a crash.
         */
        async cancel(args, api, context) {
            const record = await host
                .snapshotInteraction(api.conversationId, api.callId, withoutAbortSignal(context))
                .catch(() => undefined);
            if (record !== undefined && record.status !== "pending")
                return;
            try {
                await host.settleInteraction(api.conversationId, api.callId, "cancelled", withoutAbortSignal(context));
            }
            catch (error) {
                console.warn("ask_user_question: cancelling the seeded card failed", error);
            }
            void args;
        },
    });
}
