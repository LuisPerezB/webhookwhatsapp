// app/api/admin/upload/route.ts
import { NextRequest, NextResponse } from "next/server"
import { getSession } from "@/lib/auth"
import { supabase } from "@/lib/supabase"

// Solo estos buckets: el cliente no puede elegir un bucket arbitrario.
const BUCKETS_PERMITIDOS = new Set(["propiedades", "proyectos"])

// Tipo MIME → extensión. La extensión nunca se toma del nombre enviado por el cliente.
const TIPOS_PERMITIDOS: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
}

const TAMANO_MAX = 5 * 1024 * 1024 // 5 MB (WhatsApp acepta imágenes de hasta 5 MB)

export async function POST(request: NextRequest) {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: "No autorizado" }, { status: 401 })

    const formData = await request.formData()
    const file = formData.get("file")
    const tipo = String(formData.get("tipo") || "propiedades")

    if (!(file instanceof File)) {
        return NextResponse.json({ error: "Archivo requerido" }, { status: 400 })
    }
    if (!BUCKETS_PERMITIDOS.has(tipo)) {
        return NextResponse.json({ error: "Destino no permitido" }, { status: 400 })
    }

    const ext = TIPOS_PERMITIDOS[file.type]
    if (!ext) {
        return NextResponse.json({ error: "Formato no permitido (JPG, PNG o WebP)" }, { status: 400 })
    }
    if (file.size === 0 || file.size > TAMANO_MAX) {
        return NextResponse.json({ error: "La imagen debe pesar menos de 5 MB" }, { status: 400 })
    }

    const nombre = `${session.tenantId}/${Date.now()}-${crypto.randomUUID()}.${ext}`

    const { error } = await supabase.storage
        .from(tipo)
        .upload(nombre, file, { contentType: file.type, upsert: false })

    if (error) return NextResponse.json({ error: error.message }, { status: 400 })

    const { data: urlData } = supabase.storage
        .from(tipo)
        .getPublicUrl(nombre)

    return NextResponse.json({ url: urlData.publicUrl })
}
