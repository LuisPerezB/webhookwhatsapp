// Tipos compartidos entre el chatbot, el servidor MCP y el intérprete.

/** Lo que el bot envía por WhatsApp: texto simple, botones o lista. */
export type Respuesta = string | { tipo: "buttons" | "list"; payload: any }

export interface Filtros {
    tipo_propiedad?: string
    tipo_operacion?: string
    ubicacion?: string
    ciudad?: string | null
    sector?: string | null
    ciudad_id?: number | null
    sector_id?: number | null
    precio_min?: number
    precio_max?: number
    habitaciones_min?: number
    banos_min?: number
    con_garaje?: boolean
    acepta_mascotas?: boolean
    tipo_pago?: string
    m2_min?: number
    conjunto_cerrado?: boolean
    nueva_construccion?: boolean
    amoblado?: boolean
    con_piscina?: boolean
    con_jardin?: boolean
    ascensor?: boolean
}

export interface Interpretacion {
    intencion:
    | "buscar"        // búsqueda nueva
    | "refinar"       // agrega filtros a búsqueda actual
    | "cambiar_lugar" // quiere otra ubicación
    | "ver_detalle"   // quiere ver detalles de una propiedad de la lista
    | "ver_proyectos" // quiere ver proyectos
    | "info"          // pregunta sobre propiedad en contexto
    | "agendar"       // quiere reservar visita
    | "agente"        // quiere persona humana
    | "citas"         // ver sus citas agendadas
    | "url"           // detectó un slug/link
    | "saludo"        // saludo sin intención clara
    | "otro"          // no relacionado

    filtros_agregar: Filtros
    filtros_quitar: string[]
    slug?: string
    pregunta_sobre?: string
    numero_seleccion?: number   // si dijo "el primero", "el 2", etc.
    pedir_aclaracion?: string | null
    confianza: number
}
