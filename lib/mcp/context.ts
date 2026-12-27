/**
 * Permisos sobre el servidor MCP del bot. Cada herramienta solo se registra si el
 * contexto tiene su permiso (mínimo privilegio).
 */
export const MCP_SCOPES = ["inventario:consultar", "citas:gestionar", "asesor:derivar"] as const
export type McpScope = (typeof MCP_SCOPES)[number]

export const TODOS_LOS_PERMISOS: ReadonlySet<McpScope> = new Set(MCP_SCOPES)

/**
 * Contexto de una conexión MCP. Lo fija el bot a partir del número de WhatsApp que
 * recibió el mensaje (inquilino) y del remitente (cliente); nunca sale de los
 * argumentos que envía el modelo.
 */
export interface BotMcpContext {
    tenantId: number
    tenantNombre: string
    clienteId: number
    scopes: ReadonlySet<McpScope>
}

/** Claves propias en `_meta` y URIs de recursos (con prefijo, como pide la especificación). */
export const RESPUESTA_META_KEY = "lat.mobilio/whatsapp"
export const RESOURCE_CONTEXTO = "mobilio-bot://conversacion/contexto"
