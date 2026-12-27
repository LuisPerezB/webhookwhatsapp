import { LlmProviderError, type LlmProvider, type LlmRequest, type LlmResult, type LlmStop, type LlmToolCall } from "./types"

export interface LocalProviderOptions {
    /** URL base del servidor, p. ej. http://localhost:11434/v1 (Ollama) o http://localhost:1234/v1 (LM Studio). */
    baseUrl: string
    model: string
    apiKey?: string
    timeoutMs?: number
    fetchImpl?: typeof fetch
}

interface ChatCompletion {
    choices?: Array<{
        finish_reason?: string | null
        message?: {
            content?: string | null
            tool_calls?: Array<{ function?: { name?: string; arguments?: string | Record<string, unknown> } }>
        }
    }>
}

const FINISH: Partial<Record<string, LlmStop>> = { tool_calls: "tool_use", length: "max_tokens", content_filter: "refusal" }

/** Algunos modelos locales escriben su razonamiento dentro del texto visible. */
export function quitarRazonamiento(text: string): string {
    return text.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/<think>[\s\S]*$/, "").trim()
}

/**
 * Modelo local o autoalojado mediante la API «chat completions» que exponen Ollama,
 * LM Studio, vLLM y llama.cpp. Sin SDK: solo `fetch`. Para interpretar mensajes, el
 * modelo elegido debe admitir llamadas a herramientas (tool calling).
 */
export class LocalProvider implements LlmProvider {
    readonly id = "local"
    readonly model: string

    constructor(private readonly options: LocalProviderOptions) {
        this.model = options.model
    }

    async respond(request: LlmRequest): Promise<LlmResult> {
        const fetchImpl = this.options.fetchImpl ?? fetch
        const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 30_000)
        const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout

        let res: Response
        try {
            res = await fetchImpl(`${this.options.baseUrl.replace(/\/$/, "")}/chat/completions`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...(this.options.apiKey ? { Authorization: `Bearer ${this.options.apiKey}` } : {}),
                },
                body: JSON.stringify({
                    model: this.options.model,
                    stream: false,
                    max_tokens: request.maxTokens,
                    messages: [
                        ...(request.system ? [{ role: "system", content: request.system }] : []),
                        { role: "user", content: request.user },
                    ],
                    ...(request.tools?.length
                        ? {
                            tools: request.tools.map((t) => ({
                                type: "function",
                                function: { name: t.name, description: t.description, parameters: t.inputSchema },
                            })),
                        }
                        : {}),
                }),
                signal,
            })
        } catch (err) {
            if (request.signal?.aborted) throw err
            throw new LlmProviderError(undefined, "connection")
        }
        if (!res.ok) throw new LlmProviderError(res.status, res.status === 429 ? "rate_limited" : res.status === 401 || res.status === 403 ? "auth" : "api_error")

        let data: ChatCompletion
        try {
            data = (await res.json()) as ChatCompletion
        } catch {
            throw new LlmProviderError(res.status, "bad_response")
        }
        const choice = data.choices?.[0]
        if (!choice?.message) throw new LlmProviderError(res.status, "bad_response")

        const toolCalls: LlmToolCall[] = []
        for (const call of choice.message.tool_calls ?? []) {
            const name = call.function?.name
            if (!name) continue
            const raw = call.function?.arguments
            let input: unknown = {}
            if (raw && typeof raw === "object") input = raw
            else if (typeof raw === "string" && raw.trim()) {
                try {
                    input = JSON.parse(raw)
                } catch {
                    // Argumentos ilegibles: el servidor MCP los rechazará al validar.
                    input = { __argumentos_invalidos: true }
                }
            }
            toolCalls.push({ name, input })
        }

        const finish = choice.finish_reason ?? ""
        const stop: LlmStop = toolCalls.length ? (finish === "length" ? "max_tokens" : "tool_use") : (FINISH[finish] ?? "end")
        return {
            text: quitarRazonamiento(choice.message.content ?? ""),
            toolCalls: stop === "tool_use" ? toolCalls : [],
            stop,
        }
    }
}
