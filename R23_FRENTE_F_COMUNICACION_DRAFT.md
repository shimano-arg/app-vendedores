# R23 Frente F — Comunicación comercial (DRAFT — NO ENVIAR)

**Fecha:** 2026-12-02 · **Estado:** **BORRADOR** — NO enviar sin aprobación Mariano (R23 §16.6).

Este documento contiene el mensaje borrador para el equipo de ventas
anunciando la nueva URL del App Vendedores. **No envíar** sin autorización
expresa.

---

## Mensaje DRAFT (WhatsApp/Email al equipo Pesca+Bike)

> **Asunto:** App Vendedores — URL adicional disponible (sin cambios para vos)
>
> Hola equipo,
>
> Les compartimos que a partir del **DD/MM** el App Vendedores queda
> publicado también en una nueva URL de Firebase Hosting:
>
> **Nueva URL:** `https://app-vendedores-shimano.web.app`
> **URL actual (sigue funcionando):** `https://shimano-arg.github.io/app-vendedores/`
>
> **¿Qué cambia para vos?**
>
> - Por ahora **nada**: la app que usás hoy sigue funcionando sin ningún
>   cambio en `shimano-arg.github.io/app-vendedores`.
> - La nueva URL es la **misma app** (mismos pedidos, mismos clientes,
>   mismo login, mismo Firebase backend) servida por una infraestructura
>   nueva (Firebase Hosting en lugar de GitHub Pages).
> - Esto es un paso técnico de modernización; **no te pedimos que
>   cambies de link todavía**.
>
> **¿Para qué sirve la URL nueva?**
>
> - Nos permite tener headers de seguridad más estrictos y cache más
>   eficiente.
> - Es la misma app pero con mejor tiempo de carga desde Argentina
>   (CDN de Google Cloud, no de GitHub).
>
> **¿Cuándo "voy a cambiar" al link nuevo?**
>
> - Vamos a avisar con anticipación cuando la URL nueva pase a ser la
>   única.
> - Mínimo **7 días** de observación con las dos URLs funcionando en
>   paralelo antes de proponer el switch comercial.
> - El switch comercial requiere **aprobación expresa** de Mariano
>   después de validar que no hay regresiones.
>
> **Si entrás ahora a la URL nueva:**
>
> - Usá tu mismo email + contraseña.
> - Vas a tener que aceptar un nuevo prompt de permisos (es la primera
>   vez que el browser visita ese dominio).
> - Si algo no funciona exactamente igual, reportarlo por WhatsApp a
>   Mariano o a @soporte.
>
> **¿Qué pasa si surge un problema?**
>
> - Volvé a usar `shimano-arg.github.io/app-vendedores` — sigue
>   operativa.
> - El equipo monitorea ambas URLs en paralelo.
>
> **Instalación como app (PWA):**
>
> - Si tenés la app instalada en el celular desde GitHub Pages, no
>   reinstales nada — sigue andando igual.
> - Si querés probar la instalación desde la URL nueva, es una PWA
>   independiente: va a aparecer como "app distinta" aunque internamente
>   sean la misma.
>
> Cualquier pregunta por WhatsApp.
>
> Gracias,
> Mariano / Shimano Argentina

---

## Reglas al enviar (post-aprobación)

- Una sola vez por canal. No reenviar al día siguiente "por si no lo
  vieron".
- Enviar a vendedores Pesca + Bike + Interno; **NO** a clientes finales
  (ellos no usan la URL).
- Adjuntar screenshot del login nuevo para reducir confusión.
- Dejar registro del envío en `Desktop\Notas\COMM_LOG.md` (feedback
  `feedback_historial_meli_shimano.md` / análogo).

## Contingencia si el deploy falla después del envío

Si Mariano envía el mensaje **antes** de ejecutar el deploy (ciclo
coordinado: enviar día D → deploy día D+1) y el deploy falla:

- El mensaje queda prematuro pero sin impacto (la URL nueva simplemente
  no responde todavía).
- Enviar follow-up corto: "Equipo, el cambio quedó pendiente por tema
  técnico. Seguimos usando GH Pages como siempre."
- NO forzar un deploy apresurado para "honrar" el anuncio.

## Instrucciones post-anuncio para Mariano

- [ ] Esperar **7 días** antes de proponer el switch (R23 §17 gate).
- [ ] Durante esos 7 días: observar logs Firebase Hosting + Cloud
      Functions por regresiones (filas nuevas en `logs` que no aparezcan
      en GH Pages).
- [ ] Documentar tickets/issues reportados en
      `Desktop\Notas\R23_FRENTE_F_INCIDENTES.md`.
- [ ] Si hay regresiones no triviales → rollback (`firebase hosting:disable`)
      + reset del contador 7 días.
- [ ] Si todo OK → preparar comunicación de "switch definitivo" (URL
      nueva pasa a canónica) **con aprobación Mariano por separado**.
- [ ] GitHub Pages **continúa publicado** hasta F5 (ver
      `R23_FRENTE_F_F5_GATES_CONDICIONALES.md`).

## Audiencia sugerida (feedback whitelist Shimano 2026-08-11)

- Mariano (jefe) — ya recibe copia de todo.
- Pablo (logística) — relevante para transición.
- VDIs (Ioannis, Pachi, Santi, Nabi) — vendedores internos.
- VDEs (Boschetto, Castelaneli, Vichi, otros) — vendedores externos.

NO enviar a: clientes finales, repartidores, compliance externo.
