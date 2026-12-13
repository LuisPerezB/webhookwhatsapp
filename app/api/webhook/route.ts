import crypto from "node:crypto"
import { NextRequest, NextResponse, after } from "next/server"
import { dispatchMessage } from "@/lib/dispatcher"
import { supabase } from "@/lib/supabase"

export const runtime = "nodejs"
// El procesamiento (LLM + BD + envío) continúa después de responder a Meta.
export const maxDuration = 60

// ─────────────────────────────────────────
// Verificación de suscripción (Meta → GET)
// ─────────────────────────────────────────
export async function GET(request: NextRequest) {
    const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN
    const searchParams = request.nextUrl.searchParams
    const mode = searchParams.get("hub.mode")
    const token = searchParams.get("hub.verify_token")
    const challenge = searchParams.get("hub.challenge")

    if (!verifyToken) {
        console.error("[Webhook] WHATSAPP_VERIFY_TOKEN no configurado")
        return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    if (mode === "subscribe" && token === verifyToken) {
        return new NextResponse(challenge, { status: 200 })
    }

    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
}

// ─────────────────────────────────────────
// Eventos (Meta → POST)
// ─────────────────────────────────────────
export async function POST(request: NextRequest) {
    const raw = Buffer.from(await request.arrayBuffer())

    // 1. Firma de Meta (X-Hub-Signature-256 = HMAC-SHA256 del cuerpo con el App Secret)
    const appSecret = process.env.WHATSAPP_APP_SECRET
    if (appSecret) {
        if (!firmaValida(raw, request.headers.get("x-hub-signature-256"), appSecret)) {
            console.warn("[Webhook] Firma inválida — evento rechazado")
            return NextResponse.json({ error: "Invalid signature" }, { status: 401 })
        }
    } else if (process.env.NODE_ENV === "production") {
        console.error("[Webhook] WHATSAPP_APP_SECRET no configurado — evento rechazado")
        return NextResponse.json({ error: "Webhook not configured" }, { status: 500 })
    } else {
        console.warn("[Webhook] WHATSAPP_APP_SECRET no configurado — firma NO verificada (solo desarrollo)")
    }

    let body: any
    try {
        body = JSON.parse(raw.toString("utf8"))
    } catch {
        return NextResponse.json({ error: "JSON inválido" }, { status: 400 })
    }

    if (body?.object !== "whatsapp_business_account") {
        return NextResponse.json({ error: "Evento no válido" }, { status: 400 })
    }

    // 2. Extraer mensajes entrantes (los "statuses" de entrega se ignoran)
    const trabajos: { phoneNumberId: string; from: string; message: any }[] = []
    for (const entry of body.entry || []) {
        for (const change of entry.changes || []) {
            const value = change.value
            const phoneNumberId = value?.metadata?.phone_number_id
            for (const message of value?.messages || []) {
                trabajos.push({ phoneNumberId, from: message.from, message })
            }
        }
    }

    // 3. Responder a Meta de inmediato y procesar después: si la respuesta tarda,
    //    Meta reintenta y el cliente recibe respuestas duplicadas.
    if (trabajos.length) {
        after(async () => {
            // Secuencial para respetar el orden de los mensajes del lote
            for (const trabajo of trabajos) {
                try {
                    if (await yaProcesado(trabajo.message?.id)) continue
                    await dispatchMessage(trabajo)
                } catch (error) {
                    console.error("[Webhook] Error procesando mensaje:", error)
                }
            }
        })
    }

    return NextResponse.json({ status: "ok" }, { status: 200 })
}

function firmaValida(raw: Buffer, header: string | null, appSecret: string): boolean {
    if (!header?.startsWith("sha256=")) return false
    const recibida = Buffer.from(header.slice("sha256=".length), "hex")
    const esperada = crypto.createHmac("sha256", appSecret).update(raw).digest()
    return recibida.length === esperada.length && crypto.timingSafeEqual(recibida, esperada)
}

/**
 * Idempotencia: Meta entrega "al menos una vez". Registra el wamid y devuelve true si
 * ya se había procesado (violación de clave única 23505).
 */
async function yaProcesado(wamid?: string): Promise<boolean> {
    if (!wamid) return false
    const { error } = await supabase.from("webhook_eventos").insert({ wamid })
    if (!error) return false
    if (error.code === "23505") {
        console.log("[Webhook] Mensaje duplicado ignorado:", wamid)
        return true
    }
    // Si el registro falla por otro motivo, se procesa igual (mejor responder que perder el mensaje)
    console.error("[Webhook] No se pudo registrar el evento:", error.message)
    return false
}
