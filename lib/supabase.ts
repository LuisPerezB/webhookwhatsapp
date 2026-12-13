import { createClient, type SupabaseClient } from "@supabase/supabase-js"

// Cliente perezoso: se crea en el primer uso, no al importar el módulo. Así el build
// (que evalúa las rutas para recolectar datos) no requiere las credenciales.
let client: SupabaseClient | null = null

function getClient(): SupabaseClient {
    if (!client) {
        const url = process.env.SUPABASE_URL
        const key = process.env.SUPABASE_SERVICE_ROLE_KEY
        if (!url || !key) {
            throw new Error("SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY son obligatorios")
        }
        client = createClient(url, key, { auth: { persistSession: false } })
    }
    return client
}

export const supabase = new Proxy({} as SupabaseClient, {
    get(_target, prop) {
        const c = getClient()
        const value = (c as any)[prop]
        return typeof value === "function" ? value.bind(c) : value
    },
})
