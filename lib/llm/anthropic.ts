import Anthropic from "@anthropic-ai/sdk"
import { LlmProviderError, type LlmProvider, type LlmRequest, type LlmResult, type LlmStop } from "./types"

export interface AnthropicProviderOptions {
    model: string
    /** Opcional: solo se envía si se configura, porque no todos los modelos lo admiten. */
    effort?: "low" | "medium" | "high"
}

/** Parte del cliente oficial que usa el adaptador (permite un cliente falso en pruebas). */
export interface AnthropicClientLike {
    messages: Pick<Anthropic["messages"], "create">
}

const STOP: Partial<Record<string, LlmStop>> = { tool_use: "tool_use", max_tokens: "max_tokens", refusal: "refusal" }

/**
 * Claude mediante el SDK oficial de Anthropic. Una sola petición sin streaming:
 * las respuestas del bot son cortas (elegir una herramienta o devolver un JSON).
 */
export class AnthropicProvider implements LlmProvider {
    readonly id = "anthropic"
    readonly model: string

    constructor(
        private readonly client: AnthropicClientLike,
        private readonly options: AnthropicProviderOptions,
    ) {
        this.model = options.model
    }

    async respond(request: LlmRequest): Promise<LlmResult> {
        const tools = (request.tools ?? []).map((t) => {
            const { $schema: _omit, ...schema } = t.inputSchema
            void _omit
            return { name: t.name, description: t.description, input_schema: schema as Anthropic.Tool.InputSchema }
        })

        let message: Anthropic.Message
        try {
            message = await this.client.messages.create(
                {
                    model: this.options.model,
                    max_tokens: request.maxTokens,
                    system: request.system,
                    messages: [{ role: "user", content: request.user }],
                    ...(tools.length ? { tools } : {}),
                    ...(this.options.effort ? { output_config: { effort: this.options.effort } } : {}),
                },
                { signal: request.signal },
            )
        } catch (err) {
            if (err instanceof Anthropic.APIUserAbortError) throw err
            if (err instanceof Anthropic.RateLimitError) throw new LlmProviderError(429, "rate_limited")
            if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError)
                throw new LlmProviderError(err.status, "auth")
            if (err instanceof Anthropic.APIConnectionError) throw new LlmProviderError(undefined, "connection")
            if (err instanceof Anthropic.APIError) throw new LlmProviderError(err.status, "api_error")
            throw err
        }

        if (!Array.isArray(message?.content)) throw new LlmProviderError(undefined, "bad_response")

        const stop = STOP[message.stop_reason ?? ""] ?? "end"
        const text = message.content
            .filter((b): b is Anthropic.TextBlock => b.type === "text")
            .map((b) => b.text)
            .join("")
        // Las herramientas solo cuentan cuando el modelo paró para usarlas.
        const toolCalls =
            stop === "tool_use"
                ? message.content
                    .filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use")
                    .map((b) => ({ name: b.name, input: b.input }))
                : []
        return { text, toolCalls, stop }
    }
}
