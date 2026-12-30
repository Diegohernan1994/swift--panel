# Swift Command Desk (`swift-ops`)

Centro operativo interno para **Swift Ad Solutions** (Seda + Gabriel + Giuliano + Diego), construido sobre **Astro + Cloudflare Pages Functions + D1 + R2 + PWA Web Push + Resend**.

## 1. Ejecutar en Local (con D1 y R2 persistentes en `.local-data/`)

```powershell
cd "c:\Users\Diego\Downloads\Agente Ayrton\Agente Swift\swift-ops"
npm run preview:ops
```

Abre en el navegador: **`http://127.0.0.1:4388/`**

### Perfiles precargados (Modo Local 1-Clic o Login con `SwiftOps2026!`)
| Usuario | Rol | Escritorio | Idioma y Reloj por Defecto |
| :--- | :--- | :--- | :--- |
| **`seda`** | Directora / Dueña (`admin`) | Vista 360° de toda la agencia + aprobaciones | Inglés (`EN`) · Hora California (`PST/PDT`) |
| **`gabriel`** | Diseñador (`member`) | Aislado (sus tareas + colaboraciones/consultas) | Español (`ES`) · Doble reloj (`PT` + `ART`) |
| **`giuliano`** | CRM & Ads (`member`) | Aislado (sus tareas + colaboraciones/consultas) | Español (`ES`) · Doble reloj (`PT` + `ART`) |
| **`diego`** | IA, Web & Mantenimiento (`member`) | Aislado (sus tareas + colaboraciones/consultas) | Español (`ES`) · Doble reloj (`PT` + `ART`) |

## 2. Pasar a Producción en `swift-ops.gdtwo.com`

1. **Crear base D1 y bucket R2 en Cloudflare:**
   - D1 Database: `swift-ops-db` → ejecutar una sola vez el contenido de `ops-d1-schema.sql` en la consola D1.
   - R2 Bucket: `swift-ops-files`.
2. **Conectar Cloudflare Pages / Workers:**
   - Repositorio privado: `Diegohernan1994/swift-ops` (rama `main`).
   - Build command: `npm run build` · Build output directory: `dist`
   - Bindings: `DB` → `swift-ops-db` y `FILES` → `swift-ops-files`.
   - Custom domain: `swift-ops.gdtwo.com`.
3. **Variables de Entorno en Cloudflare Pages:**
   - `REQUIRE_LOGIN=1` *(desactiva el selector rápido local y exige usuario + contraseña PBKDF2)*
   - `APP_BASE_URL=https://swift-ops.gdtwo.com`
   - `OPENAI_API_KEY=sk-...` *(activa IA conversacional en vivo + traducción automática con GPT-4o-mini)*
   - `RESEND_API_KEY=re_...` y `SUPPORT_FROM_EMAIL=Swift Ops <ops@gdtwo.com>` *(activa envío real de correos y Daily Digest 8:30 AM PT)*
   - Cambiar las contraseñas iniciales desde la pestaña **Equipo y Perfiles** de cada integrante.
