/**
 * An in-memory host for the ask-user tool tests (Task 8): the
 * interaction seam members the tool drives (`seedInteraction`,
 * `snapshotInteraction`, `settleInteraction`) are functional over one
 * in-memory record table, `jobs.isJobRun` is configurable, and every
 * other member throws explicitly rather than hiding an accidental
 * dependency — the pattern of sigrun-todo's test/fake-host.ts.
 */

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { InteractionAnswer, InteractionRecord } from "@sigrun/shared/interactions";
import type { SigrunHost } from "@sigrun/sigrun/extension";

export interface FakeCall {
	readonly method: string;
	readonly args: readonly unknown[];
}

export interface FakeHostOptions {
	/** What `jobs.isJobRun` answers; default false. */
	readonly isJobRun?: boolean;
	/**
	 * A record `snapshotInteraction` returns for the seeded callId
	 * INSTEAD of the seeded record — the already-settled shape the
	 * post-seed snapshot read exists to catch (Review Focus 4). Set
	 * inside the seed hook so the very next snapshot sees it.
	 */
	readonly snapshotOverride?: (seeded: InteractionRecord) => InteractionRecord | undefined;
	/** Make `settleInteraction` reject (the closing-session path). */
	readonly settleRejects?: boolean;
	/** Make `seedInteraction` reject (the waiter-leak guard). */
	readonly seedRejects?: boolean;
	/**
	 * The first snapshot read of the seeded record reports PENDING and
	 * flips the record to answered — the deterministic shape of the
	 * abort race: the answer commits between the tool's post-seed
	 * snapshot and the abort's re-read.
	 */
	readonly answerAfterFirstSnapshot?: InteractionAnswer;
}

export interface FakeHost extends SigrunHost {
	readonly calls: readonly FakeCall[];
	/** The interaction table (tests seed a settled record directly). */
	readonly records: Map<string, InteractionRecord>;
	/**
	 * Point the signal seam at a live harness. A park is woken only by a signal
	 * that reaches the task, so the round trip has to use the harness's own
	 * `signal()`; the default seam fails loudly rather than hanging a park.
	 */
	attachSignals(seam: SigrunHost["signals"]): void;
	cleanup(): Promise<void>;
}

export async function createFakeHost(opts: FakeHostOptions = {}): Promise<FakeHost> {
	const root = await mkdtemp(join(tmpdir(), "sigrun-ask-user-fake-host-"));
	const calls: FakeCall[] = [];
	const record = (method: string, ...args: readonly unknown[]): void => {
		calls.push({ method, args });
	};
	const notUsed = (): (() => never) => {
		return () => {
			throw new Error("not used in ask-user tests");
		};
	};

	// The interaction table: one record per callId, terminal records stay
	// terminal (seeding a terminal record is a no-op, per the host doc).
	const records = new Map<string, InteractionRecord>();
	/** The live seam, attached by a test that runs a real harness. */
	/**
	 * The seam, backed by a live harness when a test attaches one.
	 *
	 * A park is woken ONLY by a signal that reaches the task, and the token is
	 * core's, so the fake cannot synthesize a wake: it delegates `wake()` to the
	 * attached seam. Every call the wake needs is already in `host.signals`, so
	 * the attached value is just the real one, forwarded.
	 */
	let attached: SigrunHost["signals"] | undefined;
	const wakeSeam: SigrunHost["signals"] = {
		deliver: async (taskId, token, key, value, context) => {
			if (attached === undefined) {
				throw new Error(
					"ask-user test: attachSignals() before settling a parked call",
				);
			}
			return await attached.deliver(taskId, token, key, value, context);
		},
		interactionKey: (callId: string) => ({
			signal: "sigrun.interaction.settled",
			key: callId,
		}),
		// The real wake: resolve the record, then signal with core's own token.
		wake: async (conversationId, callId, context) => {
			if (attached === undefined) return { woken: false };
			return await attached.wake(conversationId, callId, context);
		},
	};
	/**
	 * Wake whatever is parked on a settled record. The record is already
	 * terminal here; a gone waiter is ordinary, never an error.
	 */
	const wake = async (
		conversationId: unknown,
		callId: string,
	): Promise<void> => {
		await wakeSeam
			.wake(conversationId as never, callId, BACKGROUND_CONTEXT as never)
			.catch(() => undefined);
	};
	const terminal = (status: InteractionRecord["status"]): boolean =>
		status === "answered" || status === "skipped" || status === "expired" || status === "cancelled";

	const conversations: SigrunHost["conversations"] = {
		meta: notUsed(),
		entries: notUsed(),
		create: notUsed(),
		setAutoName: notUsed(),
		markContext: notUsed(),
		submit: notUsed(),
		entry: notUsed(),
		watch: notUsed(),
		list: notUsed(),
		abort: notUsed(),
		configure: notUsed(),
		compact: notUsed(),
		fork: notUsed(),
		patchMeta: notUsed(),
		upload: notUsed(),
		readFile: notUsed(),
	};

	const host: SigrunHost = {
		// Declared and embedding providers are outside this fixture's scope;
		// the fields exist because the host contract carries them.
		settings: {
			declare: <S, U>() => ({
				get: async () => ({}) as S,
				effective: async () => ({}) as S,
				user: () => ({ get: async () => ({}) as U }),
			}),
		},
		embeddings: {
			embed: async () => ({ ok: false as const, code: "not_configured" as const, message: "not used" }),
			list: async () => [],
		},
		stores: {
			user: (user) => ({
				secrets: { get: notUsed(), set: notUsed(), delete: notUsed() },
				settings: { get: notUsed(), set: notUsed() },
				paths: {
					data: join(root, "data", "users", user),
					state: join(root, "state", "users", user),
					cache: join(root, "cache", "users", user),
				},
			}),
			secrets: { get: notUsed(), set: notUsed(), delete: notUsed() },
			settings: { get: notUsed(), set: notUsed() },
			paths: {
				data: join(root, "data"),
				state: join(root, "state"),
				cache: join(root, "cache"),
			},
		},
		tools: { setUserTools: notUsed() },
		services: { connect: notUsed() },
		seedInteraction: async (_conversationId, interaction) => {
			record("seedInteraction", interaction);
			if (opts.seedRejects === true) throw new Error("store unavailable");
			const existing = records.get(interaction.callId);
			if (existing !== undefined && terminal(existing.status)) return;
			records.set(interaction.callId, interaction);
		},
		answerInteraction: async (conversationId, callId, answer) => {
			record("answerInteraction", callId);
			const existing = records.get(callId);
			if (existing === undefined || terminal(existing.status)) return false;
			records.set(callId, {
				...existing,
				status: "answered",
				answer: answer as InteractionRecord["answer"],
				answeredBy: "human",
			});
			// The settle WAKES the parked task, exactly as the answer route does:
			// a recorded answer nobody hears would leave the call parked forever.
			await wake(conversationId, callId);
			return true;
		},
		settleInteraction: async (conversationId, callId, status) => {
			record("settleInteraction", callId, status);
			if (opts.settleRejects === true) throw new Error("session is closing");
			const existing = records.get(callId);
			if (existing === undefined || terminal(existing.status)) return false;
			records.set(callId, { ...existing, status });
			await wake(conversationId, callId);
			return true;
		},
		peekInteraction: notUsed(),
		snapshotInteraction: async (_conversationId, callId) => {
			record("snapshotInteraction", callId);
			const stored = records.get(callId);
			if (stored === undefined) return undefined;
			const overridden = opts.snapshotOverride?.(stored) ?? stored;
			if (opts.answerAfterFirstSnapshot !== undefined && stored.status === "pending") {
				records.set(callId, {
					...stored,
					status: "answered",
					answer: opts.answerAfterFirstSnapshot,
					answeredBy: "human",
				});
			}
			return overridden;
		},
		setAmbient: notUsed(),
		clearAmbient: notUsed(),
		conversations,
		jobs: {
			get: notUsed(),
			activeRun: notUsed(),
			isJobRun: async () => {
				record("jobs.isJobRun");
				return opts.isJobRun ?? false;
			},
		},
		notify: notUsed(),
		notices: { post: notUsed(), clear: notUsed(), list: notUsed() },
		users: { list: notUsed(), get: notUsed() },
		accounts: {
			lookup: notUsed(),
			link: notUsed(),
			unlink: notUsed(),
			listForUser: notUsed(),
		},
		access: { accessOf: notUsed() },
		identity: { actingUser: notUsed() },
		surfaces: { changed: notUsed() },
		models: { list: notUsed(), complete: notUsed(), isLocal: notUsed() },
		commands: { list: notUsed(), run: notUsed() },
		curation: new Proxy({} as SigrunHost["curation"], {
			get: () => {
				throw new Error("not used in ask-user tests");
			},
		}),
		decisions: new Proxy({} as SigrunHost["decisions"], {
			get: () => {
				throw new Error("not used in ask-user tests");
			},
		}),
		declineInteraction: notUsed(),
		publishedHooks: { get: notUsed(), call: notUsed() },
		spillHints: { get: notUsed(), set: notUsed() },
		// The tool parks on this key. These unit tests drive the RECORD and the
		// park SHAPE; the real wake (a signal reaching a live task) is covered by
		// core's `signal-seam` suite, which has a real harness behind the seam.
		signals: {
			deliver: async (taskId, token, key, value, context) => {
				record("signals.deliver", taskId, key);
				return await wakeSeam.deliver(taskId, token, key, value, context);
			},
			interactionKey: (callId: string) => ({
				signal: "sigrun.interaction.settled",
				key: callId,
			}),
			wake: async (conversationId, callId, context) => {
				if (attached === undefined) return { woken: false };
				return await attached.wake(conversationId, callId, context);
			},
		},
	};

	return {
		...host,
		calls,
		records,
		attachSignals: (seam) => {
			attached = seam;
		},
		cleanup: async () => {
			await rm(root, { recursive: true, force: true });
		},
	};
}
