# Pisos en París

Lista de habitaciones. `index.html` es la web, publicada en Cloudflare (`npx wrangler deploy`).
Los anuncios se leen de `data.json` en la rama `claude/datos`, que actualiza la tarea en la nube; no hace falta volver a publicar.

## Añadir un piso desde la web

El botón «Añadir un piso» llama a `/api/anadir` (`worker.js`), que comprueba la clave y activa la rutina «Añadir un piso desde la web». La rutina lee el anuncio, lo guarda con `manual: true` y lo publica en `claude/datos`.

Necesita dos secretos en Cloudflare, que nunca se guardan en el repositorio:

    npx wrangler secret put RUTINA_TOKEN
    npx wrangler secret put CLAVE
