-- Mantener despierto el backend de Render (plan gratis) desde Supabase (también gratis).
-- Uso: Supabase -> SQL Editor -> pegar todo -> Run.
-- Se puede ejecutar varias veces: cron.schedule con el mismo nombre actualiza la tarea, no la duplica.
-- Para otro proyecto (plantilla): cambia solo la URL del backend.

create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;
create extension if not exists pg_net with schema extensions;

-- Cada 10 minutos de 6:00 AM a 9:59 PM hora Colombia (11:00 a 02:59 UTC; Supabase usa UTC).
-- Render se duerme tras 15 minutos sin visitas: así nunca llega a dormirse en ese horario.
-- /api/health además hace una consulta de lectura a la base, así Supabase no se pausa por inactividad.
-- Consumo: ~16 h/día = ~496 h/mes de las 750 h gratis de Render (compartidas entre todos sus servicios gratis).
select cron.schedule(
  'mantener-despierto-render',
  '*/10 11-23,0-2 * * *',
  $$select net.http_get(url := 'https://catheryne-rios-backend.onrender.com/api/health', timeout_milliseconds := 60000)$$
);

-- Domingos 2:30 AM hora Colombia: borra el historial de ejecuciones de más de 7 días para no llenar la base.
-- (Las respuestas de net._http_response se borran solas a las 6 horas.)
select cron.schedule(
  'limpiar-historial-cron',
  '30 7 * * 0',
  $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$
);

-- Consultas útiles:
--   Tareas:        select jobid, jobname, schedule, active from cron.job;
--   Ejecuciones:   select status, return_message, start_time from cron.job_run_details order by start_time desc limit 10;
--   Respuestas:    select status_code, timed_out, error_msg, created from net._http_response order by created desc limit 10;
--   Pausar:        select cron.alter_job((select jobid from cron.job where jobname = 'mantener-despierto-render'), active := false);
--   Reanudar:      select cron.alter_job((select jobid from cron.job where jobname = 'mantener-despierto-render'), active := true);
--   24 horas:      select cron.alter_job((select jobid from cron.job where jobname = 'mantener-despierto-render'), schedule := '*/10 * * * *');
--                  (~744 h/mes: solo si es el ÚNICO servicio gratis de la cuenta de Render)
--   Quitar:        select cron.unschedule('mantener-despierto-render');
