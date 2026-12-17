<p align="center"><img src="build/icon.png" width="96" alt="Puente" /></p>

<h1 align="center">Puente</h1>
<p align="center"><b>Escritorio remoto gratuito, sin cuentas y sin servidores de nadie.</b><br/>Controla tu ordenador desde otro ordenador o desde el móvil, estés donde estés.</p>

<p align="center"><img src="docs/pc.png" width="300" alt="Pantalla principal de Puente" /></p>

---

## Qué es

Puente es una alternativa sencilla a TeamViewer o AnyDesk. Abres la app, te sale un código de 9 cifras, se lo pasas a quien te va a ayudar (o lo escribes tú desde otro equipo) y, cuando aceptas, ya puede ver y manejar tu pantalla.

La diferencia es que **no hay una empresa en medio**: no te registras, no hay anuncios ni límites de tiempo, y nadie más ve tus conexiones. Para que dos equipos se encuentren por internet hace falta un pequeño "punto de encuentro"; con Puente ese punto de encuentro es tuyo, en tu cuenta gratuita de Cloudflare, y la propia app lo instala por ti.

## Qué ofrece

- **Un solo programa** para Windows y Linux: el mismo sirve para controlar y para ser controlado.
- **App para Android** para controlar tu ordenador desde el móvil (tocar = clic, botón para sacar el teclado). El móvil nunca puede ser controlado.
- **Siempre pide permiso.** El equipo controlado ve quién quiere entrar, tiene 30 segundos para aceptar y un botón *Terminar* siempre a la vista para cortar.
- **Código que cambia.** Cada vez que abres la app sale un código nuevo, y puedes pedir otro cuando quieras; el anterior deja de valer.
- **Fluido.** Hasta 60 imágenes por segundo, vídeo H.264 acelerado por hardware y un medidor de latencia en pantalla.
- **Varios monitores.** Quien controla puede pasar de una pantalla a otra.
- **Conecta casi siempre.** Si los routers no dejan una conexión directa (datos móviles, redes de empresa…), pasa solo a un modo de respaldo por tu servidor, algo más lento, y te avisa.
- **Gratis y con el código a la vista**: puedes descargarlo, usarlo y modificarlo, pero no venderlo ni hacer negocio con él ([licencia](#licencia)).

## Empezar en 3 pasos

### 1. Descarga Puente

Descárgalo **sólo** desde la página de [Releases de este repositorio](../../releases/latest):

| Sistema | Archivo |
| --- | --- |
| Windows | `Puente-x.y.z-windows-setup.exe` |
| Linux | `Puente-x.y.z-linux.AppImage` |
| Android | `Puente-android.apk` |

Puente es un proyecto personal y los instaladores no llevan un certificado de pago, así que verás avisos al instalar:

- **Windows** mostrará *"Windows protegió su PC"*: pulsa *Más información → Ejecutar de todas formas*.
- **Android** te pedirá permitir *instalar apps de origen desconocido*.

> [!WARNING]
> **No instales Puente desde otras webs, ni APKs que te pase otra persona.** Una app de control remoto da acceso total a tu equipo, así que una copia modificada sería muy peligrosa. En concreto, el APK de Android se firma con una clave de pruebas que es pública (está en este repositorio), por lo que alguien podría fabricar un APK falso que tu móvil aceptaría como "actualización" de Puente. Si sólo descargas desde *Releases* de este repositorio, no hay problema.

### 2. Crea tu servidor (una sola vez, gratis)

Necesitas una cuenta gratuita de [Cloudflare](https://dash.cloudflare.com/sign-up) (no pide tarjeta). Después, en Puente para PC:

1. Abre **Ajustes** (icono arriba a la derecha) y pulsa **¿No tienes servidor? Créalo gratis en Cloudflare**.
2. Pulsa **Abre la página de tokens**, luego *Create Token* y elige la plantilla **Edit Cloudflare Workers** (en *Zone Resources*, *All zones*). Copia el token que te da.
3. Pégalo en Puente y pulsa **Crear servidor**.

<p align="center"><img src="docs/crear-servidor.png" width="300" alt="Crear tu servidor desde Ajustes" /></p>

En unos segundos Puente instala el servidor en tu cuenta y te enseña su **dirección** (algo como `https://puente.tu-nombre.workers.dev`) y su **clave**. Este equipo ya queda configurado. **Guarda la clave** (por ejemplo, en tu gestor de contraseñas): no se vuelve a mostrar y la necesitarás en cada equipo. El token sólo se usa en ese momento: Puente no lo guarda.

### 3. Configura tus otros equipos y conecta

1. En cada uno de tus otros equipos (y en el móvil) abre **Ajustes** y pon la misma dirección y la misma clave. El botón *Copiar datos* del paso anterior te las copia juntas. Se guardan en el equipo: no hay que volver a ponerlas.
2. En el equipo que quieres controlar, mira **Tu código** (o pulsa *Copiar*).
3. En el otro, escríbelo en **Controlar otro equipo** y pulsa **Conectar**.
4. En el equipo controlado, pulsa **Aceptar**.

Para ayudar a otra persona, los dos tenéis que usar el mismo servidor: pásale la dirección y la clave del tuyo.

## La clave del servidor

La dirección de tu servidor es pública en internet: si alguien la conociera, podría usarlo con su propio Puente y gastar tu cupo gratuito. La **clave** lo impide: el servidor sólo atiende a quien la tenga, y a los demás Puente les muestra *"Clave incorrecta"*.

- **Dónde se crea:** al crear el servidor desde Ajustes, Puente la genera sola si dejas marcada la casilla *Proteger con clave* (recomendado). Si la desmarcas, el servidor funciona sin clave.
- **Dónde se pone:** en *Ajustes* de cada equipo, debajo de la dirección. Si tu servidor no tiene clave, deja ese campo vacío.
- **Cómo cambiarla o quitarla:** en Cloudflare, *Workers & Pages → puente → Settings → Variables and Secrets*, edita o borra el secreto `ACCESS_KEY`. Después ponla igual (o déjala vacía) en *Ajustes* de todos tus equipos.

## Privacidad y seguridad

- **Nadie entra sin tu permiso.** Cada conexión hay que aceptarla en el equipo controlado, que puede cortarla en cualquier momento con *Terminar*.
- **Cifrado.** La imagen, el ratón y el teclado viajan directamente de un equipo a otro, cifrados de extremo a extremo (WebRTC). En el modo de respaldo pasan cifrados por tu propio servidor, que sólo los reenvía y no guarda nada.
- **Sin terceros.** No hay cuentas, ni telemetría, ni servidores de otras personas: sólo el tuyo en Cloudflare. Ni el código ni los instaladores llevan ninguna dirección ni clave dentro.
- **Sin puertos abiertos.** Los equipos sólo hacen conexiones de salida, así que no hay que tocar el router ni el firewall.
- **Códigos de un solo uso.** El código cambia cada vez que abres la app o pulsas *Nuevo código*.
- **Coste.** El plan gratuito de Cloudflare sobra para uso personal. Si se superara su límite diario, el servidor simplemente deja de responder hasta el día siguiente: nunca te cobran nada si no has puesto tarjeta.

## Cómo funciona por dentro

```
  Equipo que controla        Tu servidor (Cloudflare)        Equipo controlado
  ┌─────────────────┐        ┌──────────────────────┐        ┌─────────────────┐
  │  "quiero entrar │ ─────► │  sala por código     │ ◄───── │  "estoy aquí    │
  │   en 123456789" │        │  (sólo presenta)     │        │   con 123456789"│
  └─────────────────┘        └──────────────────────┘        └─────────────────┘
           ▲                                                          ▲
           └════════ imagen y control directos y cifrados (WebRTC) ═══┘
```

1. Al abrirse, Puente se apunta en tu servidor con su código.
2. Cuando otro equipo escribe ese código, el servidor los presenta y les pasa los datos para conectarse.
3. Los dos abren un camino **directo** entre ellos (en la misma red, por la red local).
4. Si en 8 segundos no hay camino directo, entra el **modo de respaldo**: la imagen (H.264, 30 fps) pasa por tu servidor, cifrada, y la app lo avisa.

El servidor es un Cloudflare Worker con Durable Objects; su código está en [`server/`](server/).

<details>
<summary>Instalar el servidor sin la app (terminal o GitHub Actions)</summary>

**Con terminal** (necesita Node.js):

```bash
cd server
npm install
npx wrangler login                    # se abre el navegador para entrar en Cloudflare
npx wrangler secret put ACCESS_KEY    # opcional: la clave
npx wrangler deploy                   # muestra la dirección https://puente.<tu-cuenta>.workers.dev
```

**Con GitHub Actions** (en tu propia copia del repositorio): crea los secretos `CLOUDFLARE_API_TOKEN` y `CLOUDFLARE_ACCOUNT_ID` (y, si quieres, `PUENTE_ACCESS_KEY`) en *Settings → Secrets and variables → Actions* y lanza *Actions → Desplegar punto de encuentro*.

</details>

## Licencia

Puente se publica con la licencia [PolyForm Noncommercial 1.0.0](LICENSE). En resumen:

- ✅ **Puedes** descargarlo, usarlo, estudiar el código, modificarlo y compartirlo, gratis, para uso personal, educativo o en organizaciones sin ánimo de lucro.
- ❌ **No puedes** usarlo con fines comerciales: venderlo, cobrar por él o por un servicio basado en él, ni integrarlo en un producto de pago.
- Si lo compartes o lo modificas, mantén el aviso de autoría y la licencia.

Este resumen es orientativo; lo que vale es el [texto de la licencia](LICENSE). Si te interesa un uso comercial, abre un *issue* para hablarlo.
