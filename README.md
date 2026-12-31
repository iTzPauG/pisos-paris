# Pisos en París

Lista de habitaciones. `index.html` es la web, publicada en Cloudflare (`npx wrangler deploy`).
Los anuncios se leen de `data.json` en la rama `claude/datos`, que actualiza la tarea en la nube; no hace falta volver a publicar.

## Añadir un piso desde la web

El botón «Añadir un piso» llama a `/api/anadir` (`worker.js`), que comprueba la clave y activa la rutina «Añadir un piso desde la web». La rutina lee el anuncio, lo guarda con `manual: true` y lo publica en `claude/datos`.

Necesita dos secretos en Cloudflare, que nunca se guardan en el repositorio:

    npx wrangler secret put RUTINA_TOKEN
    npx wrangler secret put CLAVE

## Notas y marcas compartidas

`/api/notas` guarda las notas en un Durable Object (`Notas`, con SQLite). Solo se leen y se escriben con la clave, y cada persona edita y borra las suyas. No se guardan en este repositorio. El enlace personal puede llevar también el nombre: `/#clave=...&nombre=...`.

Los favoritos y las marcas (visto, contactado, descartado) son una sola lista común: cualquiera que tenga la clave las pone y las quita. Al entrar por primera vez, un dispositivo solo aporta sus marcas antiguas si el nombre contiene alguno de los textos de la entrada `base` de `PENDIENTES` (separados por comas, en minúsculas); si no, adopta la lista común y guarda una copia de las suyas en `marcas_previas` del navegador.
