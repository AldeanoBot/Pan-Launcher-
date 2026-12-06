# Pan Launcher Mobile — Proyecto Android (`.apk`)

Este directorio (`android-apk/`) contiene el proyecto completo de **Android Studio / Gradle** listo para compilar `launcher-mobile.apk` sin configuraciones manuales extra.

## 1. Compilar automáticamente en GitHub (sin instalar Android Studio)

1. Sube tu repositorio a GitHub.
2. En tu repositorio entra en **Actions → Build Pan Launcher Mobile APK → Run workflow** (o crea un tag como `git tag v1.0.0 && git push --tags`).
3. GitHub compilará `dist/`, lo incrustará dentro de la app Android y generará **`launcher-mobile.apk`** como artefacto descargable (y adjunto al Release si usaste tag `v*`).

## 2. Compilar en tu PC con Android Studio

1. Primero genera la carpeta web actualizada en la raíz del repo:
   ```bash
   npm run build
   mkdir -p android-apk/app/src/main/assets/www
   cp -r dist/* android-apk/app/src/main/assets/www/
   ```
2. Abre la carpeta `android-apk/` en **Android Studio** (o ejecuta `gradle assembleRelease` dentro de `android-apk/`).
3. Copia el APK generado a `release/launcher-mobile.apk`.

## 3. Publicarlo automáticamente en tu web

En cuanto exista uno de estos dos casos:
- Guardas el archivo compilado en **`release/launcher-mobile.apk`**, o
- Configuras la variable **`PAN_MOBILE_APK_URL`** con el enlace HTTPS directo de GitHub Releases (ej. `https://github.com/TU_USUARIO/TU_REPO/releases/latest/download/launcher-mobile.apk`),

la web de Pan Launcher detecta el `.apk` automáticamente y muestra el botón **`Descargar APK (launcher-mobile.apk)`** en **Ajustes → Descargas** para que cualquier usuario lo descargue en 1 clic.

## 4. Nota técnica sobre ejecutar Minecraft Java dentro del APK

Esta app Android (`com.panlauncher.mobile`) empaqueta toda la interfaz offline de Pan Launcher, selección de mods `.jar`, resource packs `.zip`, `options.txt`, guardado directo en `Descargas/PanLauncher/` y detección/apertura de **Zalith Launcher / PojavLauncher / MojoLauncher**.

Si más adelante quieres que ese mismo `.apk` también renderice Minecraft Java internamente sin depender de Zalith/Pojav aparte, necesitarás fusionar en Android Studio las librerías NDK nativas C/C++ (LWJGL-Android, GL4ES/MobileGlues y gestor OpenJDK ARM64) de un núcleo compatible GPL-3.0 como PojavLauncher o ZalithLauncher.
