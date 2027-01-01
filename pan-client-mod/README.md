# Compilar e incluir Pan Client Mod (`pan-client.jar`)

Este mod es universal (`1.8.9` a `26.4+`, Fabric / Quilt / NeoForge / Forge) y viene preconfigurado en Pan-Launcher.

## Opción 1: Compilar en GitHub Actions (sin instalar Java ni Gradle en tu PC)
1. Abre tu repositorio en GitHub -> pestaña **Actions**.
2. Selecciona **Build Pan Client Mod** y pulsa **Run workflow**.
3. Al terminar, descarga el artifact **`pan-client-jar`** y descomprime el `.jar` (ignora `-sources.jar`).

## Opción 2: Compilar localmente con Java 21
En Linux / macOS:
```bash
cd pan-client-mod
chmod +x gradlew
./gradlew clean build --no-daemon
```
En Windows (PowerShell / CMD):
```powershell
cd pan-client-mod
.\gradlew.bat clean build --no-daemon
```
El `.jar` final quedará en:
`pan-client-mod/build/libs/pan-client-2.0.0.jar`

## Dónde meter el `.jar` para que ya venga incluido
- **Dentro del código del launcher** (para que salga incluido en el `.exe`, `.zip` y `.mrpack`):
  Copia el archivo renombrado exactamente como:
  `public/assets/mods/pan-client.jar`
  Luego ejecuta `npm run build` para regenerar `dist/`.
- **En una instalación ya creada de Minecraft**:
  Copia el `.jar` directamente dentro de la carpeta `mods/` de tu instancia (por ejemplo `%LOCALAPPDATA%\Pan-launcher\instances\<perfil>\mods\` o `.minecraft\mods\`).
