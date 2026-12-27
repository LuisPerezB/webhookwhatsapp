import Anthropic from "@anthropic-ai/sdk"
import { describe, expect, it, vi } from "vitest"
import { createLlmProvider, modoModelo, MODELO_ANTHROPIC_POR_DEFECTO } from "../lib/llm"
import { AnthropicProvider, type AnthropicClientLike } from "../lib/llm/anthropic"
import { LocalProvider, quitarRazonamiento } from "../lib/llm/local"
import { MockProvider } from "../lib/llm/mock"
import { LlmProviderError, type LlmTool } from "../lib/llm/types"

const herramienta: LlmTool = {
    name: "buscar_propiedades",
    description: "Busca",
    inputSchema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties: { ubicacion: { type: "string" } } },
}

describe("selección del modelo por entorno", () => {
    it("usa Anthropic cuando solo hay clave, y el modelo que el bot ya usaba", () => {
        expect(modoModelo({ ANTHROPIC_API_KEY: "x" })).toBe("anthropic")
        const p = createLlmProvider({ ANTHROPIC_API_KEY: "x" })
        expect(p?.id).toBe("anthropic")
        expect(p?.model).toBe(MODELO_ANTHROPIC_POR_DEFECTO)
    })

    it("cambia de modelo y de proveedor solo con variables de entorno", () => {
        expect(createLlmProvider({ ANTHROPIC_API_KEY: "x", AGENT_MODEL: "claude-haiku-5-5" })?.model).toBe("claude-haiku-5-5")
        const local = createLlmProvider({ AGENT_PROVIDER: "local", AGENT_BASE_URL: "http://localhost:11434/v1", AGENT_MODEL: "llama3.1", ANTHROPIC_API_KEY: "x" })
        expect(local?.id).toBe("local")
        expect(local?.model).toBe("llama3.1")
        expect(createLlmProvider({ AGENT_PROVIDER: "mock" })?.id).toBe("mock")
    })

    it("queda sin modelo si falta configuración, si se apaga o si el proveedor es desconocido", () => {
        expect(modoModelo({})).toBe("desactivado")
        expect(modoModelo({ AGENT_PROVIDER: "anthropic" })).toBe("desactivado")
        expect(modoModelo({ AGENT_PROVIDER: "local", AGENT_MODEL: "x" })).toBe("desactivado")
        expect(modoModelo({ AGENT_PROVIDER: "otro", ANTHROPIC_API_KEY: "x" })).toBe("desactivado")
        expect(modoModelo({ AGENT_ENABLED: "0", ANTHROPIC_API_KEY: "x" })).toBe("desactivado")
        expect(createLlmProvider({})).toBeNull()
    })
})

describe("adaptador de Claude (SDK oficial)", () => {
    const cliente = (respuesta: unknown) => {
        const create = vi.fn(async (_params: Record<string, any>, _opts?: unknown) => respuesta)
        return { client: { messages: { create } } as unknown as AnthropicClientLike, create }
    }

    it("envía el mensaje del cliente como turno de usuario y devuelve la herramienta elegida", async () => {
        const { client, create } = cliente({
            stop_reason: "tool_use",
            content: [
                { type: "thinking", thinking: "" },
                { type: "tool_use", id: "t1", name: "buscar_propiedades", input: { ubicacion: "Daule" } },
            ],
        })
        const p = new AnthropicProvider(client, { model: "claude-haiku-4-5-20251001" })
        const r = await p.respond({ system: "reglas", user: "casa en Daule", tools: [herramienta], maxTokens: 500 })

        expect(r).toEqual({ text: "", toolCalls: [{ name: "buscar_propiedades", input: { ubicacion: "Daule" } }], stop: "tool_use" })
        const enviado = create.mock.calls[0][0]
        expect(enviado.model).toBe("claude-haiku-4-5-20251001")
        expect(enviado.system).toBe("reglas")
        expect(enviado.messages).toEqual([{ role: "user", content: "casa en Daule" }])
        expect(enviado.tools[0].input_schema.$schema).toBeUndefined()
        expect(enviado.tools[0].input_schema.type).toBe("object")
        // Parámetros que no todos los modelos admiten: no se envían si no se configuran.
        expect(enviado).not.toHaveProperty("output_config")
        expect(enviado).not.toHaveProperty("thinking")
        expect(enviado).not.toHaveProperty("temperature")
    })

    it("no ejecuta herramientas si el modelo no paró para usarlas, y reconoce un rechazo", async () => {
        const cortado = cliente({ stop_reason: "max_tokens", content: [{ type: "tool_use", id: "t", name: "buscar_propiedades", input: {} }] })
        expect((await new AnthropicProvider(cortado.client, { model: "m" }).respond({ system: "", user: "x", tools: [herramienta], maxTokens: 10 })).toolCalls).toEqual([])

        const rechazo = cliente({ stop_reason: "refusal", content: [] })
        expect((await new AnthropicProvider(rechazo.client, { model: "m" }).respond({ system: "", user: "x", maxTokens: 10 })).stop).toBe("refusal")
    })

    it("envía effort solo cuando se configura y omite tools cuando no hay", async () => {
        const { client, create } = cliente({ stop_reason: "end_turn", content: [{ type: "text", text: '{"fecha":null}' }] })
        const r = await new AnthropicProvider(client, { model: "m", effort: "low" }).respond({ system: "s", user: "u", maxTokens: 50 })
        expect(r.text).toBe('{"fecha":null}')
        const enviado = create.mock.calls[0][0]
        expect(enviado.output_config).toEqual({ effort: "low" })
        expect(enviado).not.toHaveProperty("tools")
    })

    it("traduce los errores de la API sin filtrar detalles", async () => {
        const falla = (status: number) => ({
            messages: { create: vi.fn(async () => { throw Anthropic.APIError.generate(status, { error: { message: "secreto" } }, "secreto", new Headers()) }) },
        }) as unknown as AnthropicClientLike
        const pedir = (c: AnthropicClientLike) => new AnthropicProvider(c, { model: "m" }).respond({ system: "", user: "x", maxTokens: 10 })

        await expect(pedir(falla(401))).rejects.toMatchObject({ kind: "auth", status: 401 })
        await expect(pedir(falla(429))).rejects.toMatchObject({ kind: "rate_limited" })
        await expect(pedir(falla(500))).rejects.toMatchObject({ kind: "api_error", status: 500 })
        const err = await pedir(falla(401)).catch((e) => e)
        expect(err).toBeInstanceOf(LlmProviderError)
        expect(String(err.message)).not.toContain("secreto")
    })

    it("rechaza una respuesta sin contenido", async () => {
        const { client } = cliente({ type: "error" })
        await expect(new AnthropicProvider(client, { model: "m" }).respond({ system: "", user: "x", maxTokens: 10 })).rejects.toMatchObject({ kind: "bad_response" })
    })
})

describe("adaptador de modelo local (chat completions)", () => {
    const servidor = (cuerpo: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(cuerpo), { status, headers: { "content-type": "application/json" } }))

    it("habla el formato chat completions y devuelve la herramienta elegida", async () => {
        const fetchImpl = servidor({
            choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ function: { name: "buscar_propiedades", arguments: '{"ubicacion":"Quito"}' } }] } }],
        })
        const p = new LocalProvider({ baseUrl: "http://localhost:11434/v1/", model: "llama3.1", apiKey: "k", fetchImpl: fetchImpl as unknown as typeof fetch })
        const r = await p.respond({ system: "reglas", user: "depa en Quito", tools: [herramienta], maxTokens: 300 })

        expect(r.toolCalls).toEqual([{ name: "buscar_propiedades", input: { ubicacion: "Quito" } }])
        const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
        expect(url).toBe("http://localhost:11434/v1/chat/completions")
        expect((init.headers as Record<string, string>).Authorization).toBe("Bearer k")
        const body = JSON.parse(String(init.body))
        expect(body.model).toBe("llama3.1")
        expect(body.messages).toEqual([{ role: "system", content: "reglas" }, { role: "user", content: "depa en Quito" }])
        expect(body.tools[0]).toEqual({ type: "function", function: { name: "buscar_propiedades", description: "Busca", parameters: herramienta.inputSchema } })
    })

    it("quita el razonamiento visible y acepta argumentos como objeto", async () => {
        expect(quitarRazonamiento("<think>plan</think>{\"fecha\":null}")).toBe('{"fecha":null}')
        expect(quitarRazonamiento("hola <think>sin cerrar")).toBe("hola")
        const fetchImpl = servidor({ choices: [{ finish_reason: "stop", message: { content: "<think>x</think>listo" } }] })
        const r = await new LocalProvider({ baseUrl: "http://l/v1", model: "m", fetchImpl: fetchImpl as unknown as typeof fetch }).respond({ system: "", user: "x", maxTokens: 10 })
        expect(r).toEqual({ text: "listo", toolCalls: [], stop: "end" })

        const conObjeto = servidor({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ function: { name: "t", arguments: { a: 1 } } }] } }] })
        const r2 = await new LocalProvider({ baseUrl: "http://l/v1", model: "m", fetchImpl: conObjeto as unknown as typeof fetch }).respond({ system: "", user: "x", tools: [herramienta], maxTokens: 10 })
        expect(r2.toolCalls).toEqual([{ name: "t", input: { a: 1 } }])
    })

    it("marca los argumentos ilegibles para que el servidor MCP los rechace", async () => {
        const fetchImpl = servidor({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ function: { name: "t", arguments: "{no es json" } }] } }] })
        const r = await new LocalProvider({ baseUrl: "http://l/v1", model: "m", fetchImpl: fetchImpl as unknown as typeof fetch }).respond({ system: "", user: "x", tools: [herramienta], maxTokens: 10 })
        expect(r.toolCalls[0].input).toEqual({ __argumentos_invalidos: true })
    })

    it("traduce fallos de red y de servidor", async () => {
        const caido = vi.fn(async () => { throw new TypeError("fetch failed") })
        const pedir = (f: unknown, s?: number) => new LocalProvider({ baseUrl: "http://l/v1", model: "m", fetchImpl: f as typeof fetch }).respond({ system: "", user: "x", maxTokens: 10 })
        await expect(pedir(caido)).rejects.toMatchObject({ kind: "connection" })
        await expect(pedir(servidor({}, 500))).rejects.toMatchObject({ kind: "api_error", status: 500 })
        await expect(pedir(servidor({ choices: [] }))).rejects.toMatchObject({ kind: "bad_response" })
    })
})

describe("simulador", () => {
    const tools: LlmTool[] = ["buscar_propiedades", "ver_detalle", "ver_proyectos", "hablar_con_asesor", "agendar_visita", "ver_citas", "consultar_propiedad"].map((name) => ({ name, description: name, inputSchema: { type: "object" } }))
    const mock = new MockProvider()
    const pedir = (user: string, t = tools) => mock.respond({ system: "", user, tools: t, maxTokens: 10 })

    it("elige herramientas con reglas simples y solo entre las disponibles", async () => {
        expect((await pedir("Busco casa en Daule hasta 120 mil")).toolCalls).toEqual([
            { name: "buscar_propiedades", input: { tipo_propiedad: "casa", ubicacion: "daule", precio_max: 120000 } },
        ])
        expect((await pedir("quiero arrendar un departamento")).toolCalls[0].input).toEqual({ tipo_propiedad: "departamento", tipo_operacion: "alquiler" })
        expect((await pedir("muéstrame el segundo")).toolCalls).toEqual([{ name: "ver_detalle", input: { numero: 2 } }])
        expect((await pedir("quiero hablar con un asesor")).toolCalls[0].name).toBe("hablar_con_asesor")
        expect((await pedir("¿cuál es el clima hoy?")).toolCalls).toEqual([])
        expect((await pedir("quiero hablar con un asesor", [tools[0]])).toolCalls).toEqual([])
    })

    it("sin herramientas devuelve la fecha y la hora en JSON", async () => {
        const r = await mock.respond({ system: "Hoy es 2026-12-27", user: "el 2026-12-30 a las 15:30", maxTokens: 10 })
        expect(JSON.parse(r.text)).toEqual({ fecha: "2026-12-30", hora: "15:30" })
    })
})
