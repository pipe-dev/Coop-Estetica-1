# Mantener Render Activo Gratis (\$0 USD)

> **Ya no hace falta configurar nada de esta página:** desde diciembre de 2026 el servidor se mantiene despierto
> desde Supabase (ver [`../supabase-keepalive`](../supabase-keepalive/README.md)). Lo de abajo queda solo como
> alternativa. Si activas otro, usa el mismo horario: lo que gasta las 750 h gratis de Render es el tiempo que el
> servidor pasa despierto (con cualquier método), no la cantidad de llamadas.

El backend ya incluye la ruta ultra liviana **`GET /api/ping`** (responde en <1 ms desde memoria RAM **sin consultar Supabase**).  
Por su parte, `.github/workflows/keep-alive.yml` sigue ejecutando `GET /api/health` dos veces al día para que Supabase tampoco entre en pausa.

---

## Opción recomendada (sin tarjeta, 2 minutos): **cron-job.org** o **Cloudflare Workers**

### Alternativa A: `cron-job.org` (más fácil, solo clics)
1. Crea una cuenta gratuita en **cron-job.org** y pulsa **Create cronjob**.
2. **URL:** `https://catheryne-rios-backend.onrender.com/api/ping`
3. **Execution schedule:** cada **10 minutos** (`Every 10 minutes`).
4. **Opcional (para ahorrar horas de Render en la noche):** en *Advanced*, limita las horas activas o selecciona zona horaria `America/Bogota` entre **06:00** y **22:00** (~496 horas/mes de las 750 gratis). Si este es tu único servicio gratis en Render, puedes dejarlo 24/7 (~744 horas/mes).
5. Guarda y listo.

---

### Alternativa B: Cloudflare Workers (100% bajo tu cuenta, hasta 100,000 req/día gratis)
1. Entra a **dash.cloudflare.com** -> **Workers & Pages** -> **Create** -> **Create Worker**.
2. Copia el contenido de [`worker.js`](./worker.js) en el editor y pulsa **Deploy**.
3. Ve a **Settings** -> **Trigger Events** -> **Add Cron Trigger**:
   - **Horario laboral (6:00 AM – 10:05 PM Colombia, ~496h/mes):** `*/10 11-23,0-2 * * *`
   - **24/7 completo (~744h/mes, solo si tienes 1 servicio en Render):** `*/10 * * * *`
4. Si prefieres CLI desde esta carpeta: `npx wrangler deploy` (usando [`wrangler.toml`](./wrangler.toml)).
