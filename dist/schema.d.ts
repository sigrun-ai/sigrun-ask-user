/**
 * The `ask_user_question` argument shape: the typebox schema the tool
 * declares, and `prepareAskArguments` for models that stringify the
 * array. The limits (1–4 questions, 2–4 options, header ≤ 16, label
 * ≤ 60) are the ones the design keeps from rpiv so prompting habits
 * carry over (spec §7.1); rules a schema cannot express live in
 * `validate.ts`.
 */
import { type Static } from "@earendil-works/pi-schema";
export declare const AskOptionSchema: import("@earendil-works/pi-schema").Schema<{
    label: string;
    description: string;
    preview?: string | undefined;
}>;
export declare const AskQuestionSchema: import("@earendil-works/pi-schema").Schema<{
    question: string;
    header: string;
    multiSelect?: boolean | undefined;
    options: {
        label: string;
        description: string;
        preview?: string | undefined;
    }[];
}>;
export declare const AskParamsSchema: import("@earendil-works/pi-schema").Schema<{
    questions: {
        question: string;
        header: string;
        multiSelect?: boolean | undefined;
        options: {
            label: string;
            description: string;
            preview?: string | undefined;
        }[];
    }[];
}>;
export type AskOption = Static<typeof AskOptionSchema>;
export type AskQuestion = Static<typeof AskQuestionSchema>;
export type AskParams = Static<typeof AskParamsSchema>;
/**
 * Models occasionally send the array as a JSON string; normalize that to
 * parsed form. Anything else passes through unchanged (null/undefined throw
 * here — the tool's own argument validation rejects them upstream as
 * invalid_arguments). Pure.
 */
export declare function prepareAskArguments(args: unknown): AskParams;
