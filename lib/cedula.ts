export interface DatosCedula {
    valida: boolean
    cedula: string
    nombres?: string
    apellidos?: string
    nombre_completo?: string
    error?: string
}

/**
 * Valida una cédula ecuatoriana localmente (provincia + dígito verificador, módulo 10).
 *
 * No consulta servicios externos: la versión anterior enviaba la cédula del cliente a un
 * proxy CORS de terceros (Heroku) que reenviaba la consulta a un endpoint del Registro Civil
 * no destinado a uso público. Eso exponía datos personales (LOPDP) y dependía de un servicio
 * fuera de nuestro control. Si en el futuro se contrata un proveedor de verificación de
 * identidad autorizado, se integra aquí y se completan nombres/apellidos.
 */
export async function validarCedulaAPI(cedula: string): Promise<DatosCedula> {
    if (!validarDigitoVerificador(cedula)) {
        return { valida: false, cedula, error: "Cédula inválida" }
    }
    return { valida: true, cedula }
}

export function validarDigitoVerificador(cedula: string): boolean {
    if (!/^\d{10}$/.test(cedula)) return false

    const provincia = parseInt(cedula.substring(0, 2), 10)
    // 01–24: provincias; 30: ecuatorianos registrados en el exterior
    if (!((provincia >= 1 && provincia <= 24) || provincia === 30)) return false

    // Tercer dígito < 6 para personas naturales
    if (parseInt(cedula[2], 10) >= 6) return false

    const digitos = cedula.split("").map(Number)
    const verificador = digitos[9]
    let suma = 0

    for (let i = 0; i < 9; i++) {
        let val = digitos[i]
        if (i % 2 === 0) {
            val *= 2
            if (val > 9) val -= 9
        }
        suma += val
    }

    const resultado = suma % 10 === 0 ? 0 : 10 - (suma % 10)
    return resultado === verificador
}
