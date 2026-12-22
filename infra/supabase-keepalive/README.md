# Mantener el servidor despierto gratis ($0) — método ACTIVO

**El problema:** en el plan gratis, Render apaga el servidor tras 15 minutos sin visitas (la siguiente visita
tarda ~1 minuto en responder), y Supabase pausa la base de datos tras 7 días sin actividad.

**La solución activa (desde diciembre de 2026):** la propia base de datos de Supabase llama a
`GET https://catheryne-rios-backend.onrender.com/api/health` cada 10 minutos, de **6:00 AM a 10:00 PM hora Colombia**,
usando dos extensiones gratuitas que Supabase ya trae: `pg_cron` (programador de tareas) y `pg_net` (llamadas web).
No necesita cuentas nuevas ni tarjeta.

- `/api/health` hace una consulta de lectura a la base, así que mantiene activos **el servidor y la base** a la vez.
- Consumo: ~16 h/día ≈ **496 h/mes de las 750 h gratis** de Render (esas 750 h se comparten entre todos los
  servicios gratis de la misma cuenta de Render).
- De noche (10 PM – 6 AM) el servidor se duerme: la primera visita en ese horario tarda ~1 minuto en cargar.
- Respaldo: `.github/workflows/keep-alive.yml` también llama a `/api/health` dos veces al día.
- Un domingo a la semana se borra solo el historial de ejecuciones de más de 7 días (para no llenar la base).

## Cómo verlo o cambiarlo
- **Ver las tareas:** Supabase → *Integrations* → *Cron* (aparecen `mantener-despierto-render` y `limpiar-historial-cron`).
- **Cambiar el horario, pausar o quitar:** consultas al final de [`keepalive.sql`](./keepalive.sql), en *SQL Editor*.

## Instalar en un proyecto nuevo (plantilla)
1. Abre [`keepalive.sql`](./keepalive.sql) y cambia la URL del backend.
2. Supabase → *SQL Editor* → pega todo → *Run*.
3. A los 10 minutos (dentro del horario), revisa con la consulta "Respuestas" del final del archivo:
   debe aparecer `status_code` 200.

Alternativas externas (si algún día no se quiere usar Supabase para esto): [`../cloudflare-keepalive`](../cloudflare-keepalive/README.md).
