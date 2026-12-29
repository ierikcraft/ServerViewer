<p align="center">
  <img src="build/icon.png" width="120" alt="Icono de ServerViewer">
</p>

<h1 align="center">ServerViewer</h1>

<p align="center">Mira y controla tu PC con Windows desde tu Mac, dentro de tu red local.</p>

ServerViewer muestra en el Mac la pantalla de un PC con Windows y te deja usar su ratón y su teclado, copiar archivos y ejecutar comandos. Los dos equipos se conectan directamente por la red local, sin cuentas ni servidores intermedios.

Va bien, por ejemplo, para usar como servidor un portátil con la tapa cerrada.

## Qué hace

**Pantalla**
- Vídeo en directo por WebRTC, hasta 2560 × 1600 y 30 fps. No transmite sonido.
- Ratón, rueda y teclado, con ñ, tildes y emojis sea cual sea la distribución del teclado.
- `Cmd` funciona como `Ctrl`: `Cmd+C` y `Cmd+V` copian y pegan texto entre los dos equipos.
- Pantalla completa, selector de monitor y botones para Inicio, Alt+Tab y Administrador de tareas.

**Archivos**
- Explora las carpetas y los discos del PC.
- Descarga y sube archivos o carpetas enteras, también arrastrándolos desde el Finder. Si el nombre ya existe, el archivo copiado se guarda con otro.
- Crea carpetas, cambia nombres y mueve elementos a la papelera.

**Comandos**
- Una consola de PowerShell del PC en el Mac.

**Conexión**
- Encuentra el PC en la red y se empareja con un código de un solo uso.
- Se reconecta sola si se corta la conexión o cambia la IP del PC.
- En Windows se queda en la bandeja, se abre al iniciar sesión y avisa cuando se conecta un Mac.

## Requisitos

- Un PC con Windows de 64 bits (x64).
- Un Mac con Apple Silicon o Intel.
- Los dos en la misma red local.

## Instalación

| Equipo | Archivo |
| --- | --- |
| PC con Windows | `ServerViewer-Windows.exe` |
| Mac con Apple Silicon | `ServerViewer-Mac-arm64.dmg` |
| Mac con Intel | `ServerViewer-Mac-x64.dmg` |

1. **En Windows**, ejecuta el instalador. Pide permiso de administrador para abrir el cortafuegos, solo a la red local. Al abrirse, la app muestra un código.
2. **En el Mac**, abre el `.dmg` y arrastra la app a Aplicaciones. Cuando macOS pregunte si puede usar la red local, pulsa Permitir.
3. **Escribe el código** en el Mac. Solo hace falta la primera vez.

Para usar un portátil con la tapa cerrada, activa en Windows «Seguir encendido con la tapa cerrada» y déjalo enchufado.

### Si algo no funciona

- **Windows muestra SmartScreen:** los instaladores no llevan firma de pago. Pulsa Más información > Ejecutar de todas formas.
- **El Mac bloquea la app:** Ajustes del Sistema > Privacidad y seguridad > Abrir igualmente.
- **El Mac no llega al PC (`EHOSTUNREACH`):** activa ServerViewer en Ajustes del Sistema > Privacidad y seguridad > Red local.
- **No aparece el PC:** escribe en el Mac la dirección que muestra la ventana de Windows. Usa los puertos UDP 47820 (búsqueda) y TCP 47821 (conexión).
- **La imagen sale negra con la tapa cerrada:** algunos portátiles apagan la salida de vídeo. Un adaptador HDMI «dummy» lo resuelve.

## Límites

- Arranca al **iniciar sesión** en Windows, no antes. Tras un reinicio hay que entrar en la cuenta en el propio PC.
- Con Windows bloqueado no se ve la pantalla. Archivos y Comandos siguen funcionando.
- No se pueden pulsar los avisos de administrador (UAC) ni controlar programas abiertos como administrador.

## Seguridad

- Todo el tráfico entre los equipos emparejados va cifrado, con TLS 1.3 y WebRTC.
- El código demuestra la identidad de los dos equipos y queda atado al certificado del PC, para que nadie en la red pueda suplantarlos.
- Tras diez códigos fallidos en un minuto, el PC rechaza nuevos intentos durante un rato.
- Las claves se guardan cifradas con la cuenta de cada usuario (Llavero en el Mac, DPAPI en Windows).

> [!WARNING]
> Un Mac con acceso puede hacer lo mismo que tu usuario de Windows. Puedes quitárselo cuando quieras desde la ventana del PC.

## Desarrollo

Está hecho con [Electron](https://www.electronjs.org/). La misma app hace de PC en Windows y de visor en el Mac.

```bash
npm install && node node_modules/electron/install.js
npm start           # abre la app
npm test            # pruebas del núcleo
npm run test:e2e    # dos copias de la app hablando entre sí
```

Para crear los instaladores en `dist/`, desde un Mac:

```bash
npm run vendor      # binario de Windows, necesario antes de dist:win
npm run dist:win
npm run dist:mac
```

| Carpeta | Contenido |
| --- | --- |
| `src/host` | El PC: servidor, captura de pantalla, ratón y teclado, archivos |
| `src/client` | El visor: conexión y copias de archivos |
| `src/shared` | Lo común: búsqueda en la red, emparejamiento y almacenamiento |
| `src/ui` | Las ventanas de las dos apps |
| `test` | Pruebas del núcleo y de extremo a extremo |
