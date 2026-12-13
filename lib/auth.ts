import { SignJWT, jwtVerify } from "jose"
import { cookies } from "next/headers"

// Sin valor por defecto en producción: un secreto conocido permitiría falsificar sesiones.
function getJwtSecret(): Uint8Array {
    const secret = process.env.JWT_SECRET
    if (secret && secret.length >= 32) return new TextEncoder().encode(secret)
    if (process.env.NODE_ENV === "production") {
        throw new Error("JWT_SECRET no configurado o demasiado corto (mínimo 32 caracteres)")
    }
    return new TextEncoder().encode("inmobilia-dev-only-secret-no-usar-en-produccion")
}

const COOKIE_NAME = "inmobilia_session"
const COOKIE_MAX_AGE = 60 * 60 * 8 // 8 horas

export interface SessionPayload {
    userId: number
    tenantId: number
    email: string
    rol: string
    nombres: string
}

export async function signSession(payload: SessionPayload): Promise<string> {
    return await new SignJWT({ ...payload })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuedAt()
        .setExpirationTime("8h")
        .sign(getJwtSecret())
}

export async function verifySession(token: string): Promise<SessionPayload | null> {
    try {
        const { payload } = await jwtVerify(token, getJwtSecret())
        return payload as unknown as SessionPayload
    } catch {
        return null
    }
}

export async function getSession(): Promise<SessionPayload | null> {
    const cookieStore = await cookies()
    const token = cookieStore.get(COOKIE_NAME)?.value
    if (!token) return null
    return await verifySession(token)
}

export async function setSessionCookie(token: string) {
    const cookieStore = await cookies()
    cookieStore.set(COOKIE_NAME, token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        maxAge: COOKIE_MAX_AGE,
        path: "/",
    })
}

export async function clearSessionCookie() {
    const cookieStore = await cookies()
    cookieStore.delete(COOKIE_NAME)
}