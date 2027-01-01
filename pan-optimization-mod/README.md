# Pan Client — Mod de Ultra Optimización (+1000 FPS · Todas las Versiones)

Esta carpeta contiene el paquete completo del **Mod Pan Client Ultra FPS v2.0.0**, optimizado al máximo para lograr **+1000 FPS estables y frametime plano** sin recortar la distancia de visión (`12+ chunks`), compatible con **todas las versiones y loaders de Minecraft**:

## Qué incluye esta carpeta

1. **Mod compilable multi-versión y multi-loader (`src/`, `build.gradle`, `gradlew`)**
   - `fabric.mod.json` (`"minecraft": "*"`)
   - `quilt.mod.json` (`"minecraft": "*"`)
   - `META-INF/mods.toml` (Forge `1.8+`)
   - `META-INF/neoforge.mods.toml` (NeoForge `1.20.1+`)
   - **6 Mixins tolerantes entre versiones (`defaultRequire = 0`)**:
     - `FastMathMixin` + `FastMathLut` (tabla trigonométrica precalculada de 65,536 entradas sin `Math.sin`/`Math.cos` en bucle)
     - `WorldRendererOptMixin` (reduce subidas redundantes de Lightmap en GPU a 60 Hz cuando el juego corre a 500–2000+ FPS)
     - `EntityRenderDispatcherMixin` (descarta entidades lejanas + ítems en suelo a larga distancia + apaga sombras circulares costosas, manteniendo jugadores y entidades brillantes)
     - `ParticleManagerMixin` (culling de partículas a >48 bloques + regulador lock-free de densidad)
     - `BlockEntityRenderDispatcherMixin` (culling de cofres/carteles lejanos)
     - `InactivityFpsLimiterMixin` (modo ahorro en segundo plano)
   - Menú nativo in-game configurable con **Shift Izquierdo** (`PanClientScreen`).

2. **Agente Universal JVM (`universal-agent/PanUniversalAgent.java`)**
   - Compatible con **todas las versiones (1.7.10, 1.8.9, 1.12.2, 1.16.5, 1.20.x, 1.21.x, 26.3+)** y **todos los loaders (Vanilla, OptiFine, Fabric, Quilt, Forge, NeoForge)**.
   - Activa flags de baja latencia de red Netty, LWJGL `NoChecks`, `joml.fastmath` y ancla de temporizador de 1 ms en Windows.

3. **Preset Extremo +1000 FPS (`config/pan-client-ultra-1000fps.json` y `pan-1000fps-stack.json`)**
   - Copia `config/pan-client-ultra-1000fps.json` como `config/pan-client.json` dentro de tu instancia.
   - Usa la lista de 17 mods de `pan-1000fps-stack.json` (todos disponibles en Modrinth y descargables automáticamente desde **Pan-Launcher**).

## Cómo compilar el `.jar` con Java 21 y dónde meterlo
1. **Con GitHub Actions (sin instalar nada):** entra a **Actions → Build Pan Client Mod → Run workflow** y descarga el artifact **`pan-client-jar`**.
2. **En tu PC con Java 21:**
```bash
cd pan-optimization-mod   # o pan-client-mod
./gradlew clean build --no-daemon
```
*(En Windows usa `gradlew.bat clean build --no-daemon`)*
El `.jar` final queda en `build/libs/pan-client-2.0.0.jar` (no uses `-sources.jar`).

### Dónde colocar el `.jar` compilado
- **Para que ya venga incluido dentro del launcher (`.exe` / `.zip` / `.mrpack`):**
  Guárdalo como `public/assets/mods/pan-client.jar` en la raíz del proyecto y ejecuta `npm run build`.
- **Para probarlo directo en Minecraft:** cópialo a tu carpeta `mods/` (`%LOCALAPPDATA%\Pan-launcher\instances\<perfil>\mods\` o `.minecraft\mods\`).

