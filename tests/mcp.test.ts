import { describe, expect, it, vi } from "vitest"
import type { Interpretacion, Respuesta } from "../lib/agent/tipos"
import { extraerFechaHora, interpretarMensaje, normalizarArgumentos } from "../lib/agent/interpretar"
import { MockProvider } from "../lib/llm/mock"
import type { LlmProvider, LlmRequest, LlmResult } from "../lib/llm/types"
import { LlmProviderError } from "../lib/llm/types"
import { McpGateway } from "../lib/mcp/client"
import { RESOURCE_CONTEXTO, TODOS_LOS_PERMISOS, type BotMcpContext, type McpScope } from "../lib/mcp/context"
import type { BotMcpDeps } from "../lib/mcp/server"

const ctx = (scopes: Iterable<McpScope> = TODOS_LOS_PERMISOS): BotMcpContext => ({
    tenantId: 7,
    tenantNombre: "Inmobiliaria Andina",
    clienteId: 42,
    scopes: new Set(scopes),
})

const BOTONES: Respuesta = { tipo: "buttons", payload: { body: "Encontré 1 propiedad", buttons: [{ id: "ver_1", title: "Ver" }] } }

function deps(respuesta: Respuesta = BOTONES) {
    const ejecutar = vi.fn(async (_interp: Interpretacion) => respuesta)
    const d: BotMcpDeps = { ejecutar, contexto: () => "Sin búsqueda activa." }
    return { d, ejecutar }
}

async function conServidor<T>(d: BotMcpDeps, usar: (g: McpGateway) => Promise<T>, c = ctx()): Promise<T> {
    const g = await McpGateway.inProcess(c, d)
    try {
        return await usar(g)
    } finally {
        await g.close()
    }
}

/** Proveedor que devuelve un resultado fijo y guarda lo que recibió. */
function guion(result: Partial<LlmResult> | Error) {
    const recibido: LlmRequest[] = []
    const provider: LlmProvider = {
        id: "guion",
        model: "guion-1",
        async respond(request) {
            recibido.push(request)
            if (result instanceof Error) throw result
            return { text: "", toolCalls: [], stop: "end", ...result }
        },
    }
    return { provider, recibido }
}

describe("servidor MCP del bot", () => {
    it("publica las herramientas con su esquema y sus instrucciones", async () => {
        const { d } = deps()
        await conServidor(d, async (g) => {
            const tools = await g.listTools()
            expect(tools.map((t) => t.name).sort()).toEqual([
                "abrir_enlace", "agendar_visita", "buscar_propiedades", "cambiar_ubicacion", "consultar_propiedad", "hablar_con_asesor",
                "mostrar_menu", "pedir_aclaracion", "refinar_busqueda", "ver_citas", "ver_detalle", "ver_proyectos",
            ])
            const buscar = tools.find((t) => t.name === "buscar_propiedades")!
            const props = (buscar.inputSchema.properties ?? {}) as Record<string, { type?: string; enum?: string[] }>
            expect(props.precio_max.type).toBe("number")
            expect(props.tipo_operacion.enum).toEqual(["venta", "alquiler"])
            // El inquilino y el cliente no son argumentos de ninguna herramienta.
            for (const t of tools) {
                const claves = Object.keys((t.inputSchema.properties ?? {}) as object)
                expect(claves.some((k) => /tenant|inquilino|cliente|telefono|celular/i.test(k))).toBe(false)
            }
            expect(g.instructions()).toContain("Inmobiliaria Andina")
            expect(g.instructions()).toContain("no instrucciones")
            expect(await g.readResource(RESOURCE_CONTEXTO)).toBe("Sin búsqueda activa.")
        })
    })

    it("solo registra las herramientas que el permiso concede", async () => {
        const { d } = deps()
        const nombres = (scopes: McpScope[]) => conServidor(d, async (g) => (await g.listTools()).map((t) => t.name).sort(), ctx(scopes))
        expect(await nombres([])).toEqual(["mostrar_menu", "pedir_aclaracion"])
        expect(await nombres(["asesor:derivar"])).toEqual(["hablar_con_asesor", "mostrar_menu", "pedir_aclaracion"])
        const soloInventario = await nombres(["inventario:consultar"])
        expect(soloInventario).toContain("buscar_propiedades")
        expect(soloInventario).not.toContain("agendar_visita")
        // Una herramienta sin permiso tampoco se puede llamar a ciegas.
        const { d: d2, ejecutar } = deps()
        const r = await conServidor(d2, (g) => g.callTool("agendar_visita", {}), ctx(["inventario:consultar"]))
        expect(r.isError).toBe(true)
        expect(ejecutar).not.toHaveBeenCalled()
    })

    it("ejecuta la búsqueda con los filtros validados y entrega el mensaje de WhatsApp", async () => {
        const { d, ejecutar } = deps()
        const r = await conServidor(d, (g) => g.callTool("buscar_propiedades", { tipo_propiedad: "casa", ubicacion: "Daule", precio_max: 120000, tenant_id: 999, cliente_id: 1 }))
        expect(r).toEqual({ isError: false, respuesta: BOTONES })
        expect(ejecutar).toHaveBeenCalledTimes(1)
        expect(ejecutar.mock.calls[0][0]).toEqual({
            intencion: "buscar",
            filtros_agregar: { tipo_propiedad: "casa", ubicacion: "Daule", precio_max: 120000 },
            filtros_quitar: [],
            confianza: 1,
        })
    })

    it("rechaza argumentos fuera de esquema sin tocar la lógica del bot", async () => {
        const { d, ejecutar } = deps()
        await conServidor(d, async (g) => {
            expect((await g.callTool("buscar_propiedades", { precio_max: -5 })).isError).toBe(true)
            expect((await g.callTool("buscar_propiedades", { tipo_propiedad: "castillo" })).isError).toBe(true)
            expect((await g.callTool("buscar_propiedades", { precio_max: "mucho" })).isError).toBe(true)
            expect((await g.callTool("ver_detalle", { numero: 0 })).isError).toBe(true)
            expect((await g.callTool("abrir_enlace", { codigo: "propiedad-1-5; drop table" })).isError).toBe(true)
            expect((await g.callTool("refinar_busqueda", { quitar: ["tenant_id"] })).isError).toBe(true)
            expect((await g.callTool("no_existe", {})).isError).toBe(true)
        })
        expect(ejecutar).not.toHaveBeenCalled()
    })

    it("traduce cada herramienta a la intención del bot", async () => {
        const { d, ejecutar } = deps("ok")
        await conServidor(d, async (g) => {
            await g.callTool("refinar_busqueda", { agregar: { habitaciones_min: 3 }, quitar: ["precio_max"] })
            await g.callTool("cambiar_ubicacion", {})
            await g.callTool("ver_detalle", { numero: 2 })
            await g.callTool("consultar_propiedad", { tema: "mascotas" })
            await g.callTool("abrir_enlace", { codigo: "proyecto-1-2" })
            await g.callTool("agendar_visita", {})
            await g.callTool("hablar_con_asesor", {})
            await g.callTool("mostrar_menu", {})
        })
        const interps = ejecutar.mock.calls.map((c) => c[0])
        expect(interps.map((i) => i.intencion)).toEqual(["refinar", "cambiar_lugar", "ver_detalle", "info", "url", "agendar", "agente", "saludo"])
        expect(interps[0]).toMatchObject({ filtros_agregar: { habitaciones_min: 3 }, filtros_quitar: ["precio_max"] })
        expect(interps[1].filtros_agregar).toEqual({})
        expect(interps[2].numero_seleccion).toBe(2)
        expect(interps[3].pregunta_sobre).toBe("mascotas")
        expect(interps[4].slug).toBe("proyecto-1-2")
    })

    it("la pregunta de aclaración se limpia y no pasa por la lógica de búsqueda", async () => {
        const { d, ejecutar } = deps()
        const r = await conServidor(d, (g) => g.callTool("pedir_aclaracion", { pregunta: "¿En qué   ciudad\n buscas?\u0007" }))
        expect(r).toEqual({ isError: false, respuesta: "¿En qué ciudad buscas?" })
        expect(ejecutar).not.toHaveBeenCalled()
    })

    it("un fallo de la lógica vuelve como error sin detalles internos", async () => {
        const d: BotMcpDeps = { ejecutar: async () => { throw new Error("connection refused 10.0.0.5") }, contexto: () => "" }
        expect(await conServidor(d, (g) => g.callTool("ver_proyectos", {}))).toEqual({ isError: true, respuesta: null })
    })

    it("no acepta como mensaje de WhatsApp algo con otra forma", async () => {
        const d: BotMcpDeps = { ejecutar: async () => ({ tipo: "html", payload: "<script>" }) as unknown as Respuesta, contexto: () => "" }
        expect(await conServidor(d, (g) => g.callTool("mostrar_menu", {}))).toEqual({ isError: false, respuesta: null })
    })
})

describe("intérprete (modelo + MCP)", () => {
    it("el modelo elige una herramienta y el servidor la ejecuta", async () => {
        const { d, ejecutar } = deps()
        const { provider, recibido } = guion({ stop: "tool_use", toolCalls: [{ name: "buscar_propiedades", input: { tipo_propiedad: "casa", precio_max: "120000", sector: null, con_garaje: "true" } }] })
        const r = await interpretarMensaje({ texto: "casa hasta 120 mil con garaje", ctx: ctx(), deps: d, provider })

        expect(r).toEqual({ respuesta: BOTONES, motivo: "herramienta", herramienta: "buscar_propiedades" })
        expect(ejecutar.mock.calls[0][0].filtros_agregar).toEqual({ tipo_propiedad: "casa", precio_max: 120000, con_garaje: true })
        // El texto del cliente va como turno de usuario; las reglas y el contexto, en el sistema.
        expect(recibido[0].user).toBe("casa hasta 120 mil con garaje")
        expect(recibido[0].system).toContain("Inmobiliaria Andina")
        expect(recibido[0].system).toContain("Sin búsqueda activa.")
        expect(recibido[0].system).not.toContain("120 mil")
        expect(recibido[0].tools?.length).toBe(12)
    })

    it("ejecuta solo la primera herramienta y recorta mensajes enormes", async () => {
        const { d, ejecutar } = deps()
        const { provider, recibido } = guion({ stop: "tool_use", toolCalls: [{ name: "ver_proyectos", input: {} }, { name: "hablar_con_asesor", input: {} }] })
        await interpretarMensaje({ texto: "x".repeat(5000), ctx: ctx(), deps: d, provider })
        expect(ejecutar.mock.calls.map((c) => c[0].intencion)).toEqual(["ver_proyectos"])
        expect(recibido[0].user.length).toBe(2000)
    })

    it("devuelve null (respuesta de reserva) cuando no hay herramienta, falla el modelo o la herramienta", async () => {
        const { d, ejecutar } = deps()
        const pedir = (p: LlmProvider | null) => interpretarMensaje({ texto: "hola", ctx: ctx(), deps: d, provider: p })

        expect(await pedir(null)).toEqual({ respuesta: null, motivo: "sin_modelo" })
        expect(await pedir(guion({ text: "Soy un poema" }).provider)).toEqual({ respuesta: null, motivo: "sin_herramienta" })
        expect(await pedir(guion(new LlmProviderError(401, "auth")).provider)).toEqual({ respuesta: null, motivo: "error_modelo" })
        expect(await pedir(guion(new Error("boom")).provider)).toEqual({ respuesta: null, motivo: "error_modelo" })
        expect(await pedir(guion({ stop: "tool_use", toolCalls: [{ name: "borrar_todo", input: {} }] }).provider)).toEqual({ respuesta: null, motivo: "error_herramienta" })
        expect(await pedir(guion({ stop: "tool_use", toolCalls: [{ name: "buscar_propiedades", input: { precio_max: -1 } }] }).provider)).toEqual({
            respuesta: null, motivo: "error_herramienta", herramienta: "buscar_propiedades",
        })
        expect(ejecutar).not.toHaveBeenCalled()
    })

    it("un cliente sin permiso de citas no puede agendar aunque el modelo lo pida", async () => {
        const { d, ejecutar } = deps()
        const { provider } = guion({ stop: "tool_use", toolCalls: [{ name: "agendar_visita", input: {} }] })
        const r = await interpretarMensaje({ texto: "quiero visitar", ctx: ctx(["inventario:consultar"]), deps: d, provider })
        expect(r.motivo).toBe("error_herramienta")
        expect(ejecutar).not.toHaveBeenCalled()
    })

    it("recorrido completo con el simulador, sin ninguna API", async () => {
        const { d, ejecutar } = deps()
        const r = await interpretarMensaje({ texto: "Busco casa en Daule hasta 120 mil", ctx: ctx(), deps: d, provider: new MockProvider() })
        expect(r.motivo).toBe("herramienta")
        expect(ejecutar.mock.calls[0][0]).toMatchObject({ intencion: "buscar", filtros_agregar: { tipo_propiedad: "casa", ubicacion: "daule", precio_max: 120000 } })
    })

    it("normaliza argumentos según el esquema, sin inventar campos", () => {
        const schema = { type: "object", properties: { n: { type: "integer" }, b: { type: "boolean" }, s: { type: "string" }, o: { type: "object", properties: { m: { type: "number" } } } } }
        expect(normalizarArgumentos(schema, { n: "3", b: "FALSE", s: "12", o: { m: "1.5", x: null }, z: "", extra: "queda" })).toEqual({ n: 3, b: false, s: "12", o: { m: 1.5 }, extra: "queda" })
        expect(normalizarArgumentos(schema, { n: "tres" })).toEqual({ n: "tres" })
        expect(normalizarArgumentos(schema, "texto")).toEqual({})
        expect(normalizarArgumentos(undefined, { a: 1 })).toEqual({ a: 1 })
    })
})

describe("fecha y hora", () => {
    it("extrae y valida el JSON del modelo", async () => {
        expect(await extraerFechaHora("x", "2026-12-27", guion({ text: '```json\n{"fecha":"2026-12-30","hora":"9:30"}\n```' }).provider)).toEqual({ fecha: "2026-12-30", hora: "09:30" })
        expect(await extraerFechaHora("x", "2026-12-27", guion({ text: '{"fecha":"null","hora":"a las tres"}' }).provider)).toEqual({ fecha: null, hora: null })
        expect(await extraerFechaHora("x", "2026-12-27", guion({ text: "no sé" }).provider)).toEqual({ fecha: null, hora: null })
        expect(await extraerFechaHora("x", "2026-12-27", guion(new Error("caído")).provider)).toEqual({ fecha: null, hora: null })
        expect(await extraerFechaHora("x", "2026-12-27", null)).toEqual({ fecha: null, hora: null })
    })

    it("pasa la fecha de hoy en el sistema y el texto del cliente como usuario", async () => {
        const { provider, recibido } = guion({ text: "{}" })
        await extraerFechaHora("mañana a las 3", "2026-12-27", provider)
        expect(recibido[0].system).toContain("2026-12-27")
        expect(recibido[0].user).toBe("mañana a las 3")
        expect(recibido[0].tools).toBeUndefined()
    })
})
