/**
 * The terminal outcome of one question, as the result formatter reads it.
 *
 * This module used to hold an in-memory `Waiters` registry: a promise per
 * callId resolved by the `interactionSettled` lifecycle event, plus a
 * `shuttingDown` flag so a clean restart could leave the record pending for the
 * rerun. pi-durable 1.12's tool PARKS made that whole mechanism unnecessary —
 * the wait now lives in the task, and the record is what says what happened, so
 * nothing here needs to be told a restart from a cancellation.
 */
import type { JsonValue } from "@earendil-works/chord/json";
/** The terminal outcome of one wait. */
export type Settled = {
    status: "answered";
    values: Record<string, JsonValue>;
} | {
    status: "skipped";
    declinedVia?: "button" | "message";
} | {
    status: "expired" | "cancelled";
};
