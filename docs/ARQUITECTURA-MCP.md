# Arquitectura: modelo intercambiable y herramientas por MCP

Cómo interpreta el bot los mensajes libres de WhatsApp.

```
WhatsApp (Meta) → /api/webhook → dispatcher → chatbot
   capas 1–3: botones, pasos guiados y comandos exactos (sin modelo)
   capa 4:    intérprete = proveedor de modelo + cliente MCP
                 → servidor MCP «mobilio-whatsapp» (mismo proceso)
                     → lógica del bot (inventario del inquilino, citas, asesor)
```

## Piezas

| Pieza | Archivo | Qué hace |
|---|---|---|
| Proveedor de modelo | `lib/llm/` | Interfaz única `LlmProvider`. Adaptadores: Claude (SDK oficial), modelo local (API «chat completions») y simulador. Se elige en `lib/llm/index.ts` solo por variables de entorno. |
| Servidor MCP | `lib/mcp/server.ts` | Publica 12 herramientas con esquema (zod), instrucciones y un recurso con el contexto de la conversación. Valida los argumentos y aplica permisos. |
| Cliente MCP | `lib/mcp/client.ts` | Única puerta del intérprete hacia las herramientas (transporte en memoria). |
| Intérprete | `lib/agent/interpretar.ts` | Pide al modelo que elija una herramienta, normaliza los argumentos y la ejecuta por MCP. |
| Lógica del bot | `lib/chatbot.ts` | Sin cambios de comportamiento: búsqueda, detalle, citas, derivación. |

## Cambiar de modelo

Solo variables de entorno (ver `.env.example`); no se toca código.

- Claude: `ANTHROPIC_API_KEY` y, si se quiere otro modelo, `AGENT_MODEL`.
- Modelo local: `AGENT_PROVIDER=local`, `AGENT_BASE_URL`, `AGENT_MODEL`. Debe admitir llamadas a herramientas.
- Sin modelo (`AGENT_ENABLED=0` o sin clave): los botones, los pasos guiados y los comandos siguen funcionando; el texto libre recibe el menú de ayuda.

## Reglas que cumple

- El modelo no redacta lo que recibe el cliente: elige una herramienta y el bot arma el mensaje con datos del inventario. La única excepción es `pedir_aclaracion` (una pregunta corta, limpiada y limitada a 300 caracteres).
- El inquilino y el cliente salen del número de WhatsApp que recibió el mensaje y del remitente; no son argumentos de ninguna herramienta.
- El texto del cliente viaja como turno de usuario, nunca dentro de las instrucciones.
- Argumentos fuera de esquema, herramientas desconocidas o sin permiso se rechazan antes de llegar a la lógica del bot.
- Si el modelo falla o no elige herramienta, el bot usa su respuesta de reserva. En el registro queda el tipo de error, sin texto del cliente ni credenciales.
- Una respuesta por mensaje: solo se ejecuta la primera herramienta que pida el modelo.

## Pruebas

```bash
npm test
```

30 pruebas: selección de proveedor por entorno, adaptadores de Claude y de modelo local (con respuestas simuladas), simulador, servidor MCP (esquemas, permisos, validación) e intérprete.

Verificación de punta a punta del 27 de diciembre de 2026, en local: base Postgres con `schema.sql`, API REST equivalente a la de Supabase, y Meta, Anthropic y un servidor «chat completions» simulados. Se probó el mismo recorrido (saludo, búsqueda, detalle, proyectos, mensaje fuera de tema, botón) con seis configuraciones: simulador, modelo local, Claude con el modelo por defecto, Claude con otro modelo por `AGENT_MODEL`, Claude respondiendo 401 y sin modelo.

## No incluido todavía

- No se ha probado contra la API real de Anthropic ni contra un modelo local real: solo contra respuestas simuladas con el formato de cada una.
- El servidor MCP corre dentro del bot. No hay un endpoint `/api/mcp` para clientes externos.
- Memoria de preferencias del cliente entre conversaciones (las sesiones siguen caducando como antes).
