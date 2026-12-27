/**
 * Contrato único entre el bot y cualquier modelo de lenguaje. El resto del código
 * solo conoce esta interfaz: cambiar de Claude a un modelo local es configuración
 * (ver lib/llm/index.ts), no código.
 */

/** Herramienta tal como la publica el servidor MCP (JSON Schema de entrada). */
export interface LlmTool {
    name: string
    description: string
    inputSchema: Record<string, unknown>
}

export interface LlmRequest {
    /** Instrucciones del sistema (las del servidor MCP más el contexto de la conversación). */
    system: string
    /** Mensaje del cliente. Va siempre como turno de usuario, nunca dentro de las instrucciones. */
    user: string
    /** Herramientas disponibles; sin herramientas el modelo responde solo texto. */
    tools?: LlmTool[]
    maxTokens: number
    signal?: AbortSignal
}

export interface LlmToolCall {
    name: string
    input: unknown
}

export type LlmStop = "tool_use" | "end" | "max_tokens" | "refusal"

export interface LlmResult {
    text: string
    /** Solo se rellenan cuando el modelo terminó pidiendo usar herramientas. */
    toolCalls: LlmToolCall[]
    stop: LlmStop
}

export interface LlmProvider {
    readonly id: string
    readonly model: string
    respond(request: LlmRequest): Promise<LlmResult>
}

export type LlmErrorKind = "rate_limited" | "auth" | "connection" | "api_error" | "bad_response"

/** Fallo del proveedor, sin datos del cliente ni credenciales en el mensaje. */
export class LlmProviderError extends Error {
    constructor(
        readonly status: number | undefined,
        readonly kind: LlmErrorKind,
    ) {
        super(`Proveedor de modelo: ${kind}${status ? ` (HTTP ${status})` : ""}`)
        this.name = "LlmProviderError"
    }
}
