// Cloudflare Worker gratuito para mantener el backend en Render despierto en horario laboral
// Despliegue en 1 minuto: https://dash.cloudflare.com -> Workers & Pages -> Create Worker -> Pegar código -> Triggers -> Cron

const DEFAULT_PING_URL = 'https://catheryne-rios-backend.onrender.com/api/ping';

export default {
  async scheduled(_event, env, ctx) {
    const targetUrl = env?.PING_URL || DEFAULT_PING_URL;
    ctx.waitUntil(
      fetch(targetUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'CatheryneRios-KeepAlive/1.0',
          'Cache-Control': 'no-cache',
        },
      })
        .then(async (res) => {
          console.log(`[KeepAlive] ${targetUrl} -> HTTP ${res.status}`);
        })
        .catch((err) => {
          console.error('[KeepAlive] Error:', err?.message || err);
        }),
    );
  },

  async fetch(_request, env) {
    return Response.json({
      ok: true,
      service: 'Catheryne Ríos Estética Keep-Alive',
      target: env?.PING_URL || DEFAULT_PING_URL,
      scheduleColombia: 'Cada 10 min de 6:00 AM a 10:05 PM COT (~496h/mes)',
    });
  },
};
