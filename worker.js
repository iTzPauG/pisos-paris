// /api/anadir: recibe un enlace y activa la rutina que añade el piso.
// /api/notas: notas y marcas (favorito, visto, contactado, descartado) compartidas. Solo se leen y se escriben con la clave.
import { DurableObject } from 'cloudflare:workers';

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

// Comprueba origen, límite de intentos y clave. Devuelve { d } o { fallo }.
async function entrar(req, env, limite, max) {
  if (req.headers.get('origin') !== new URL(req.url).origin) return { fallo: json({ error: 'Petición no permitida.' }, 403) };
  if (!env.CLAVE) return { fallo: json({ error: 'Esta función todavía no está activada.' }, 503) };
  const { success } = await limite.limit({ key: req.headers.get('cf-connecting-ip') || 'local' });
  if (!success) return { fallo: json({ error: 'Demasiados intentos. Espera un minuto.' }, 429) };
  const raw = await req.text();
  if (raw.length > max) return { fallo: json({ error: 'El texto es demasiado largo.' }, 413) };
  let d;
  try { d = JSON.parse(raw); } catch { return { fallo: json({ error: 'Petición no válida.' }, 400) }; }
  const [a, b] = await Promise.all([sha(String(d?.clave ?? '')), sha(env.CLAVE)]);
  if (!crypto.subtle.timingSafeEqual(a, b)) return { fallo: json({ error: 'La clave no es correcta.', campo: 'clave' }, 401) };
  return { d };
}

const mismo = (a, b) => a.toLowerCase() === b.toLowerCase();
const cadena = (x, max) => (typeof x === 'string' ? x.trim().slice(0, max) : '');

const TIPOS = ['favorito', 'visto', 'contactado', 'descartado'];
const OPUESTA = { contactado: 'descartado', descartado: 'contactado' };
// Una marca válida, o null. Los favoritos guardan una copia del piso por si el anuncio desaparece.
function marca(m) {
  const piso = cadena(m?.piso, 100), tipo = m?.tipo;
  if (!piso || !TIPOS.includes(tipo)) return null;
  const p = m.datos, datos = tipo === 'favorito' && p && typeof p === 'object' && p.id === piso && /^https:\/\//.test(p.url) ? JSON.stringify(p) : null;
  return { piso, tipo, datos: datos && datos.length <= 6000 ? datos : null };
}

export class Notas extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS notas (id TEXT PRIMARY KEY, piso TEXT NOT NULL, autor TEXT NOT NULL, t TEXT NOT NULL, d INTEGER NOT NULL)');
    // activa = 0 recuerda que alguien quitó la marca, para que una copia antigua no la recupere
    this.sql.exec('CREATE TABLE IF NOT EXISTS marcas (piso TEXT NOT NULL, tipo TEXT NOT NULL, activa INTEGER NOT NULL, autor TEXT NOT NULL, d INTEGER NOT NULL, datos TEXT, PRIMARY KEY (piso, tipo))');
  }
  ver() { return this.sql.exec('SELECT id, piso, autor, t, d FROM notas ORDER BY d, id').toArray(); }
  crear(notas) {
    if (this.sql.exec('SELECT COUNT(*) AS n FROM notas').one().n + notas.length > 2000) return false;
    for (const n of notas) this.sql.exec('INSERT OR IGNORE INTO notas (id, piso, autor, t, d) VALUES (?, ?, ?, ?, ?)', n.id, n.piso, n.autor, n.t, n.d);
    return true;
  }
  marcas() { return this.sql.exec('SELECT piso, tipo, autor, d, datos FROM marcas WHERE activa = 1 ORDER BY d, piso, tipo').toArray(); }
  // Las marcas son comunes: cualquiera de los dos las pone y las quita
  marcar({ piso, tipo, datos }, activa, autor) {
    if (this.sql.exec('SELECT COUNT(*) AS n FROM marcas').one().n >= 5000) return false;
    const pon = (t, a) => this.sql.exec('INSERT INTO marcas VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (piso, tipo) DO UPDATE SET activa = excluded.activa, autor = excluded.autor, d = excluded.d, datos = excluded.datos', piso, t, a, autor, Date.now(), a ? datos : null);
    pon(tipo, activa ? 1 : 0);
    if (activa && OPUESTA[tipo]) pon(OPUESTA[tipo], 0);
    return true;
  }
  // Marcas que un dispositivo tenía guardadas antes de compartirlas: no pisan lo que ya haya
  base(L, autor) {
    for (const m of L) {
      const toca = OPUESTA[m.tipo] ? this.sql.exec('SELECT 1 FROM marcas WHERE piso = ? AND tipo IN (?, ?)', m.piso, m.tipo, OPUESTA[m.tipo]).toArray().length : 0;
      if (!toca) this.sql.exec('INSERT OR IGNORE INTO marcas VALUES (?, ?, 1, ?, ?, ?)', m.piso, m.tipo, autor, Date.now(), m.datos);
    }
  }
  // Cada persona cambia solo sus notas
  suya(id, autor) { const [n] = this.sql.exec('SELECT autor FROM notas WHERE id = ?', id).toArray(); return !n || mismo(n.autor, autor); }
  editar(id, autor, t) { if (!this.suya(id, autor)) return false; this.sql.exec('UPDATE notas SET t = ? WHERE id = ?', t, id); return true; }
  borrar(id, autor) { if (!this.suya(id, autor)) return false; this.sql.exec('DELETE FROM notas WHERE id = ?', id); return true; }
}

async function notas(req, env) {
  const { d, fallo } = await entrar(req, env, env.LIMITE_NOTAS, 250000);
  if (fallo) return fallo;
  const bd = env.NOTAS.get(env.NOTAS.idFromName('pisos')), mal = m => json({ error: m }, 400);
  if (d.op !== 'ver') {
    const autor = cadena(d.nombre, 30), id = cadena(d.id, 40), t = cadena(d.t, 2000);
    if (!autor) return json({ error: 'Escribe tu nombre.', campo: 'nombre' }, 400);
    if (d.op === 'crear') {
      const L = (Array.isArray(d.notas) ? d.notas : []).slice(0, 100).map(n => ({
        id: cadena(n?.id, 40), piso: cadena(n?.piso, 100), autor, t: cadena(n?.t, 2000), d: Math.min(Number.isFinite(n?.d) ? Math.trunc(n.d) : Date.now(), Date.now()),
      }));
      if (!L.length || L.some(n => !/^[\w-]{8,40}$/.test(n.id) || !n.piso || !n.t)) return mal('La nota está vacía o no es válida.');
      if (!(await bd.crear(L))) return mal('Hay demasiadas notas. Borra alguna.');
    } else if (d.op === 'editar') {
      if (!id || !t) return mal('La nota está vacía.');
      if (!(await bd.editar(id, autor, t))) return json({ error: 'Solo puedes editar tus notas.' }, 403);
    } else if (d.op === 'borrar') {
      if (!(await bd.borrar(id, autor))) return json({ error: 'Solo puedes borrar tus notas.' }, 403);
    } else if (d.op === 'marcar') {
      const m = marca(d.marca);
      if (!m) return mal('Petición no válida.');
      if (!(await bd.marcar(m, !!d.activa, autor))) return mal('Hay demasiadas marcas.');
    } else if (d.op === 'base') {
      // Solo cuentan las marcas antiguas de quien figura en la entrada «base» de PENDIENTES
      const nombres = (await env.PENDIENTES.get('base') || '').split(',').filter(Boolean);
      if (nombres.some(n => autor.toLowerCase().includes(n))) {
        const L = (Array.isArray(d.marcas) ? d.marcas : []).slice(0, 1000).map(marca).filter(Boolean);
        await bd.base(L, autor);
        await env.PENDIENTES.put('base_hecha', JSON.stringify({ marcas: L.length, fecha: new Date().toISOString() }));
      }
    } else return mal('Petición no válida.');
  }
  return json({ notas: await bd.ver(), marcas: await bd.marcas() });
}

async function anadir(req, env) {
  if (!env.RUTINA_TOKEN) return json({ error: 'Esta función todavía no está activada.' }, 503);
  const { d, fallo } = await entrar(req, env, env.LIMITE, 40000);
  if (fallo) return fallo;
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
    if (pathname === '/api/notas' && req.method === 'POST') return notas(req, env);
    if (pathname.startsWith('/api/')) return json({ error: 'No existe.' }, 404);
    return env.ASSETS.fetch(req);
  },
};
