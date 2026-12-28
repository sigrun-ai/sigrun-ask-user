# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-28

### Changed

- **A question now waits by PARKING, so the wait survives a restart.**

  The card was always durable; the wait was not. It lived in an in-memory
  `Waiters` map keyed by callId and resolved by the `interactionSettled`
  lifecycle event — so a restart dropped every waiter, which is why the tool
  carried `waiters.shuttingDown` to tell a clean shutdown (leave the record
  pending for the rerun) from a real cancellation, and why a crash could be
  told from neither.

  The tool now seeds `parkedTaskId: api.taskId` and returns a park. Whichever
  path settles the record wakes that task, and the call runs again — with no
  invocation held in the meantime, so a question awaiting a human no longer
  keeps a process alive. The record stays authoritative: a signal says "look
  again", never "here is the answer", so a lost or duplicated signal cannot
  fabricate one.

  Cancellation moved to `cancel()`, which re-reads the record first, so a
  human's answer can never be overwritten by the tool's own settle.

  `@sigrun/sigrun` is now a peer at `>=0.26.0`: the park calls
  `host.signals`, which earlier cores do not carry.

## [0.2.3] - 2026-12-26

### Changed

- Every schema is built with pi-schema instead of TypeBox. pi-durable 1.5.0 dropped TypeBox for its own library, and 1.12.0's tool and published-hook contracts are typed through `JsonSchema` and validated with pi-schema's `compile`, so the host no longer carries a compatible TypeBox copy. No behaviour change: objects stay open, and the emitted JSON Schema keeps the same shape apart from pi-schema's own rendering of a literal union (`{ enum }` where TypeBox wrote an `anyOf` of consts). `typebox` is no longer a dependency.

## [0.2.2] - 2026-12-26

### Changed

- The test fake host satisfies core 0.23.0's `SigrunHost` contract, which carries the tool-output spill's narrowing-hint surface (`spillHints`). The tools suite's no-park helper reads pi-durable 1.6.1's flat park tag.
- pi-durable 1.12.0, pi-ai 1.12.0 and chord 1.12.0, with the declared peers moved to `~1.12.0` and the dev pins to `1.12.0` — the shape a 1.12.0 host requires, since its loader quarantines an extension whose declared peer excludes the running host and treats pi-durable as an EXACT host module.
- The dev toolchain moves with the family: TypeScript 7.1.2 and vitest 5.1.2.

## [0.2.1] - 2026-11-24

### Fixed
- The fake host now satisfies the whole host contract the release gate
  typechecks (`conversations.setAutoName`/`markContext`, scoped
  `secrets.delete`, `models.isLocal`, and the host-level settings/embeddings
  surfaces), so the tag's test job can go green.


## [0.2.0] - 2026-11-24

### Changed

- pi-durable 1.6.0 (and the chord 1.6.0 it pulls in). chord moved `Context`,
  `Draft`, `JsonValue` and `copyJson` off its root into
  `@earendil-works/chord/context`, `/delta` and `/json`, so imports point
  there; a tool's `execute()` may now return a `ToolPark` instead of a
  result, so callers that annotate or read a result handle the union.
  The declared `@earendil-works/*` peers are raised to `~1.6.0`, which is
  what makes this release installable under a 1.6.0 host.

## [0.1.2] - 2026-11-08
- CI: test against the latest released core (core-ref: release). No code change.

## [0.1.1] - 2026-11-07

## [Unreleased]

### Changed

- peer pi-durable/pi-ai/chord ~1.5.0 (requires sigrun 0.11.0).

## [0.1.0] - 2026-11-05
### Added
- The `ask_user_question` argument contract: `AskParamsSchema` (1–4
  questions, 2–4 options, header ≤ 16 chars, label ≤ 60 chars) plus
  `prepareAskArguments` for models that stringify the array.
- `validateAsk`: unique option labels per question, unique headers, the
  reserved labels `Other` / `Type something.`, and no preview on
  multi-select questions.
- `buildCard`: the question card tree — a submit-mode form with one
  section per question, each holding a required choice labelled with the
  full question text, the ` (Recommended)` suffix mapping to
  `recommended: true`, and a free-text "Type something" row on every
  choice.
- The `ask_user_question` tool (model-only, `replay: "safe"`): validate,
  refuse in scheduled job runs, register the waiter, seed the card
  idempotently per call id, one snapshot read, then wait for the human.
  Declines come back as results, not errors; a clean shutdown leaves the
  card pending for the post-restart rerun; any other abort settles it
  `cancelled` and rethrows the original abort. No timer ever answers.
- `Waiters`: the callId-keyed registry joining `interactionSettled`
  events to in-flight waits.
- `formatResult`: the settled outcome folded into the tool output and
  `details`.
- The extension factory: `interactionKinds: ["ask.questions"]`,
  `interactiveTools: ["ask_user_question"]`, the `interactionSettled`
  and `harnessShutdown` lifecycle handlers.
- The prompt section: the asking discipline, rendered only when the
  run's agent carries `ask_user_question`.
