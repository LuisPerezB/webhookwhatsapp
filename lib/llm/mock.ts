import type { LlmProvider, LlmRequest, LlmResult } from "./types"

/**
 * Simulador sin costo para pruebas y desarrollo (AGENT_PROVIDER=mock). No es un
 * modelo: elige herramientas con reglas simples sobre el texto. Sirve para probar
 * el recorrido completo (webhook → MCP → respuesta) sin llamar a ninguna API.
 */
export class MockProvider implements LlmProvider {
    readonly id = "mock"
    readonly model = "mock"

    async respond(request: LlmRequest): Promise<LlmResult> {
        const disponibles = new Set((request.tools ?? []).map((t) => t.name))
        const texto = request.user
        const t = texto.toLowerCase()

        // Sin herramientas: extracción de fecha y hora en JSON.
        if (disponibles.size === 0) {
            const fecha = /(\d{4}-\d{2}-\d{2})/.exec(texto)?.[1] ?? null
            const hora = /\b(\d{1,2}:\d{2})\b/.exec(texto)?.[1] ?? null
            return { text: JSON.stringify({ fecha, hora }), toolCalls: [], stop: "end" }
        }

        const usar = (name: string, input: Record<string, unknown> = {}): LlmResult | null =>
            disponibles.has(name) ? { text: "", toolCalls: [{ name, input }], stop: "tool_use" } : null
        const nada: LlmResult = { text: "", toolCalls: [], stop: "end" }

        if (/asesor|humano|persona real/.test(t)) return usar("hablar_con_asesor") ?? nada
        if (/agendar|visita|reservar/.test(t)) return usar("agendar_visita") ?? nada
        if (/\bcitas?\b/.test(t)) return usar("ver_citas") ?? nada
        if (/proyecto/.test(t)) return usar("ver_proyectos") ?? nada

        const ordinal = /primer/.test(t) ? 1 : /segund/.test(t) ? 2 : /tercer/.test(t) ? 3 : Number(/\b(?:el|la|número|numero)\s+(\d{1,2})\b/.exec(t)?.[1] ?? 0)
        if (ordinal > 0) return usar("ver_detalle", { numero: ordinal }) ?? nada

        const tipo = /\bcasa\b|\bvilla\b/.test(t) ? "casa"
            : /\bdepa\b|departamento|\bapto\b/.test(t) ? "departamento"
            : /terreno|\blote\b|\bsolar\b/.test(t) ? "terreno"
            : /\blocal\b|comercial/.test(t) ? "comercial"
            : /oficina/.test(t) ? "oficina"
            : null
        if (tipo || /busco|buscar|arr(?:i?e)nd|alquil|comprar/.test(t)) {
            const filtros: Record<string, unknown> = {}
            if (tipo) filtros.tipo_propiedad = tipo
            if (/arr(?:i?e)nd|alquil|rent/.test(t)) filtros.tipo_operacion = "alquiler"
            else if (/compr|venta/.test(t)) filtros.tipo_operacion = "venta"
            const lugar = /\ben\s+([a-záéíóúñ ]{3,40}?)(?=\s+(?:hasta|con|de|por|desde)\b|[,.]|$)/.exec(t)?.[1]?.trim()
            if (lugar && !/venta|arriendo|alquiler/.test(lugar)) filtros.ubicacion = lugar
            const precio = /hasta\s*\$?\s*(\d[\d.,]*)\s*(mil|k)?/.exec(t)
            if (precio) {
                const n = Number(precio[1].replace(/[.,]/g, ""))
                if (Number.isFinite(n) && n > 0) filtros.precio_max = precio[2] ? n * 1000 : n
            }
            return usar("buscar_propiedades", filtros) ?? nada
        }

        const tema = /precio|cu[aá]nto/.test(t) ? "precio"
            : /mascota/.test(t) ? "mascotas"
            : /garaje|parqueadero/.test(t) ? "garaje"
            : /biess|iess/.test(t) ? "biess"
            : /escritura/.test(t) ? "escritura"
            : /al[ií]cuota/.test(t) ? "alicuota"
            : /disponib/.test(t) ? "disponibilidad"
            : null
        if (tema) return usar("consultar_propiedad", { tema }) ?? nada

        return nada
    }
}
