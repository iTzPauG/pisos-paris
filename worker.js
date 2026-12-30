// Recibe un enlace desde la web y activa la rutina que añade el piso.
const MAX_DIA = 15;
const json = (o, status = 200) => Response.json(o, { status, headers: { 'cache-control': 'no-store' } });
const sha = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');

export function limpiar(texto) {
  let u;
  try { u = new URL(String(texto).trim()); } catch { return null; }
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !/\.[a-z]{2,}$/i.test(u.hostname)) return null;
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|mc_|at_|xtor|email|token|auth)/i.test(k)) u.searchParams.delete(k);
  return u.href.length <= 500 ? u.href : null;
}

async function anadir(req, env) {
  if (req.headers.get('origin') !== new URL(req.url).origin) return json({ error: 'Petición no permitida.' }, 403);
  if (!env.CLAVE || !env.RUTINA_TOKEN) return json({ error: 'Esta función todavía no está activada.' }, 503);
  const { success } = await env.LIMITE.limit({ key: req.headers.get('cf-connecting-ip') || 'local' });
  if (!success) return json({ error: 'Demasiados intentos. Espera un minuto.' }, 429);
  const raw = await req.text();
  if (raw.length > 40000) return json({ error: 'El texto es demasiado largo.' }, 413);
  let d;
  try { d = JSON.parse(raw); } catch { return json({ error: 'Petición no válida.' }, 400); }
  const [a, b] = await Promise.all([sha(String(d?.clave ?? '')), sha(env.CLAVE)]);
  if (!crypto.subtle.timingSafeEqual(a, b)) return json({ error: 'La clave no es correcta.', campo: 'clave' }, 401);
  const url = limpiar(d.enlace);
  if (!url) return json({ error: 'Ese enlace no es válido. Copia la dirección completa del anuncio.', campo: 'enlace' }, 400);
  const texto = String(d.texto ?? '').slice(0, 20000);

  const id = 'p:' + hex(await sha(url)).slice(0, 32);
  const previo = await env.PENDIENTES.get(id, 'json');
  if (previo && Date.now() - previo.creado < 10 * 60e3) return json({ ok: true, url, repetido: true });
  const dia = 'n:' + new Date().toISOString().slice(0, 10), n = +(await env.PENDIENTES.get(dia) || 0);
  if (n >= MAX_DIA) return json({ error: 'Hoy ya se han añadido ' + MAX_DIA + ' pisos. Prueba mañana.' }, 429);

  let r;
  try {
    r = await fetch(env.RUTINA_URL, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + env.RUTINA_TOKEN, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'experimental-cc-routine-2026-04-01', 'content-type': 'application/json' },
      body: JSON.stringify({ text: JSON.stringify({ enlace: url, texto }) }),
    });
  } catch (e) { console.error('rutina', e.message); return json({ error: 'No se ha podido conectar. Prueba otra vez en un rato.' }, 502); }
  if (!r.ok) {
    console.error('rutina', r.status, (await r.text()).slice(0, 300));
    return json({ error: r.status === 429 ? 'Se ha llegado al límite de uso. Prueba más tarde.' : 'No se ha podido activar la búsqueda. Avisa a quien lleva la web.' }, 502);
  }
  await Promise.all([
    env.PENDIENTES.put(id, JSON.stringify({ url, creado: Date.now() }), { expirationTtl: 86400 }),
    env.PENDIENTES.put(dia, String(n + 1), { expirationTtl: 172800 }),
  ]);
  return json({ ok: true, url });
}

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (pathname === '/api/anadir' && req.method === 'POST') return anadir(req, env);
    if (pathname.startsWith('/api/')) return json({ error: 'No existe.' }, 404);
    return env.ASSETS.fetch(req);
  },
};
