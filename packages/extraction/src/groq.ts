import Groq from "groq-sdk";
import { ExtractionError } from "./errors.js";
import type { ExtractionRequest, LlmClient } from "./llm.js";
import { responseJsonSchema, SYSTEM_PROMPT } from "./prompt.js";

export interface GroqOptions {
  apiKey: string | undefined;
  model: string;
  baseURL?: string | undefined;
}

export function createGroqClient({ apiKey, model, baseURL }: GroqOptions): LlmClient {
  // The SDK retries 429s, 5xx and timeouts, honouring Retry-After.
  const groq = apiKey
    ? new Groq({ apiKey, maxRetries: 3, timeout: 60_000, ...(baseURL && { baseURL }) })
    : null;

  return {
    model,
    async complete({ documentType, prompt }: ExtractionRequest) {
      if (!groq) {
        throw new ExtractionError(
          "LLM_ERROR",
          "GROQ_API_KEY is not set. Add it to .env, restart the worker, then retry.",
        );
      }
      try {
        const completion = await groq.chat.completions.create({
          model,
          temperature: 0,
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: prompt },
          ],
          response_format: {
            type: "json_schema",
            json_schema: {
              name: "extraction",
              strict: true,
              schema: responseJsonSchema(documentType),
            },
          },
        });
        const content = completion.choices[0]?.message.content;
        if (!content) {
          throw new ExtractionError("INVALID_RESPONSE", "The model returned an empty response.");
        }
        return content;
      } catch (cause) {
        if (cause instanceof ExtractionError) throw cause;
        const detail = cause instanceof Error ? cause.message : String(cause);
        throw new ExtractionError("LLM_ERROR", `The LLM request failed: ${detail}`.slice(0, 500), {
          cause,
        });
      }
    },
  };
}
