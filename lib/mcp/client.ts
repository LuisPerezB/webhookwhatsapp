import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { Respuesta } from "../agent/tipos"
import type { LlmTool } from "../llm/types"
import { RESPUESTA_META_KEY, type BotMcpContext } from "./context"
import { createBotMcpServer, type BotMcpDeps } from "./server"

export interface McpToolOutcome {
    isError: boolean
    /** Mensaje de WhatsApp que el servidor dejó en `_meta`; null si no hay uno válido. */
    respuesta: Respuesta | null
}

const HOST_INFO = { name: "mobilio-whatsapp-bot", version: "1.0.0" }
const TOOL_TIMEOUT_MS = 30_000

/** Solo se acepta la forma que el bot sabe enviar por WhatsApp. */
function leerRespuesta(meta: unknown): Respuesta | null {
    const raw = (meta as Record<string, unknown> | undefined)?.[RESPUESTA_META_KEY]
    if (typeof raw === "string") return raw.length > 0 ? raw : null
    if (raw && typeof raw === "object") {
        const r = raw as { tipo?: unknown; payload?: unknown }
        if ((r.tipo === "buttons" || r.tipo === "list") && r.payload && typeof r.payload === "object") return raw as Respuesta
    }
    return null
}

/**
 * Puerta única del intérprete hacia las herramientas del bot. El intérprete no
 * conoce el inventario ni la base de datos: solo habla MCP. Hoy el servidor corre en
 * el mismo proceso (transporte en memoria, sin salto de red).
 */
export class McpGateway {
    private constructor(
        private readonly client: Client,
        private readonly dispose: () => Promise<void>,
    ) {}

    static async inProcess(ctx: BotMcpContext, deps: BotMcpDeps): Promise<McpGateway> {
        const server = createBotMcpServer(ctx, deps)
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
        const client = new Client(HOST_INFO)
        await server.connect(serverSide)
        await client.connect(clientSide)
        return new McpGateway(client, async () => {
            await client.close().catch(() => {})
            await server.close().catch(() => {})
        })
    }

    /** Instrucciones de uso que publica el servidor (van al prompt de sistema). */
    instructions(): string {
        return this.client.getInstructions() ?? ""
    }

    async listTools(): Promise<LlmTool[]> {
        const tools: LlmTool[] = []
        let cursor: string | undefined
        do {
            const page = await this.client.listTools(cursor ? { cursor } : undefined)
            for (const t of page.tools) {
                tools.push({
                    name: t.name,
                    description: t.description ?? t.title ?? t.name,
                    inputSchema: t.inputSchema as Record<string, unknown>,
                })
            }
            cursor = page.nextCursor
        } while (cursor)
        return tools
    }

    /** Nunca lanza: un fallo vuelve como resultado con `isError`. */
    async callTool(name: string, args: unknown): Promise<McpToolOutcome> {
        try {
            const result = await this.client.callTool(
                { name, arguments: (args && typeof args === "object" && !Array.isArray(args) ? args : {}) as Record<string, unknown> },
                undefined,
                { timeout: TOOL_TIMEOUT_MS },
            )
            const isError = result.isError === true
            return { isError, respuesta: isError ? null : leerRespuesta(result._meta) }
        } catch {
            return { isError: true, respuesta: null }
        }
    }

    /** Texto de un recurso, o null si no existe. */
    async readResource(uri: string): Promise<string | null> {
        try {
            const result = await this.client.readResource({ uri }, { timeout: TOOL_TIMEOUT_MS })
            const first = result.contents[0]
            return first && "text" in first && typeof first.text === "string" ? first.text : null
        } catch {
            return null
        }
    }

    close(): Promise<void> {
        return this.dispose()
    }
}
