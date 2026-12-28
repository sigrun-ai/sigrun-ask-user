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
export {};
