import Anthropic from "@anthropic-ai/sdk"
import { AnthropicProvider } from "./anthropic"
import { LocalProvider } from "./local"
import { MockProvider } from "./mock"
import type { LlmProvider } from "./types"

/**
 * El modelo de lenguaje se elige SOLO por variables de entorno; el resto del bot no
 * cambia al pasar de la nube a un modelo local.
 *
 *   AGENT_PROVIDER=anthropic  → API de Anthropic (ANTHROPIC_API_KEY)
 *   AGENT_PROVIDER=local      → modelo local/autoalojado con API «chat completions»
 *                               (AGENT_BASE_URL, AGENT_MODEL, AGENT_API_KEY opcional)
 *   AGENT_PROVIDER=mock       → simulador para pruebas (sin costo)
 *   AGENT_ENABLED=0           → sin modelo: el bot atiende solo con botones y comandos
 *
 * Sin AGENT_PROVIDER se usa Anthropic si hay ANTHROPIC_API_KEY.
 */
export type ModoModelo = "anthropic" | "local" | "mock" | "desactivado"
type Env = Record<string, string | undefined>

/** El modelo que el bot ya usaba; se cambia con AGENT_MODEL. */
export const MODELO_ANTHROPIC_POR_DEFECTO = "claude-haiku-4-5-20251001"

export function modoModelo(env: Env = process.env): ModoModelo {
    if (env.AGENT_ENABLED === "0") return "desactivado"
    switch (env.AGENT_PROVIDER) {
        case "mock":
            return "mock"
        case "local":
            return env.AGENT_BASE_URL && env.AGENT_MODEL ? "local" : "desactivado"
        case "anthropic":
        case undefined:
        case "":
            return env.ANTHROPIC_API_KEY ? "anthropic" : "desactivado"
        default:
            // Valor desconocido: mejor sin modelo que con uno no previsto.
            return "desactivado"
    }
}

export function createLlmProvider(env: Env = process.env): LlmProvider | null {
    switch (modoModelo(env)) {
        case "anthropic": {
            const effort = env.AGENT_EFFORT === "low" || env.AGENT_EFFORT === "medium" || env.AGENT_EFFORT === "high" ? env.AGENT_EFFORT : undefined
            return new AnthropicProvider(new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 20_000 }), {
                model: env.AGENT_MODEL || MODELO_ANTHROPIC_POR_DEFECTO,
                effort,
            })
        }
        case "local":
            return new LocalProvider({ baseUrl: env.AGENT_BASE_URL!, model: env.AGENT_MODEL!, apiKey: env.AGENT_API_KEY })
        case "mock":
            return new MockProvider()
        default:
            return null
    }
}

let singleton: LlmProvider | null | undefined

/** Proveedor del proceso, resuelto una sola vez a partir del entorno. */
export function getLlmProvider(): LlmProvider | null {
    if (singleton === undefined) singleton = createLlmProvider()
    return singleton
}
