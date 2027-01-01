package com.panlauncher.client;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import org.lwjgl.glfw.GLFW;

import java.io.Reader;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;

public final class PanClientConfig {
    private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();
    private static volatile PanClientConfig instance;
    private static Path configPath;

    public boolean enabled = true;
    public int menuKeyCode = GLFW.GLFW_KEY_LEFT_SHIFT;
    public String menuKeyName = "key.keyboard.left.shift";
    public boolean particleCulling = true;
    public int particleDensityPercent = 25;
    public boolean entityCulling = true;
    public int entityMaxDistance = 64;
    public boolean distantItemCulling = true;
    public boolean entityShadowDisable = true;
    public boolean blockEntityCulling = true;
    public int blockEntityMaxDistance = 48;
    public boolean fastMath = true;
    public boolean lightmapThrottle = true;
    public boolean fastHudBatching = true;
    public int unfocusedFpsCap = 15;
    public boolean showFpsHud = true;
    public boolean showFrametimeHud = true;
    public boolean showCoordsHud = false;
    public boolean toggleSprint = true;

    public static synchronized void init(Path gameDir) {
        configPath = gameDir.resolve("config").resolve("pan-client.json");
        load();
    }

    public static PanClientConfig get() {
        PanClientConfig current = instance;
        if (current == null) {
            current = new PanClientConfig();
            instance = current;
        }
        return current;
    }

    public static synchronized void load() {
        PanClientConfig loaded = new PanClientConfig();
        if (configPath != null && Files.isRegularFile(configPath)) {
            try (Reader reader = Files.newBufferedReader(configPath, StandardCharsets.UTF_8)) {
                PanClientConfig parsed = GSON.fromJson(reader, PanClientConfig.class);
                if (parsed != null) {
                    loaded = parsed;
                }
            } catch (Exception ignored) {
                // Keep safe defaults if config is corrupted or partially written
            }
        }
        loaded.clamp();
        instance = loaded;
        if (configPath != null && !Files.exists(configPath)) {
            save();
        }
    }

    public static synchronized void save() {
        PanClientConfig current = get();
        current.clamp();
        if (configPath == null) {
            return;
        }
        try {
            Files.createDirectories(configPath.getParent());
            Path temp = configPath.resolveSibling("pan-client.json.tmp");
            try (Writer writer = Files.newBufferedWriter(temp, StandardCharsets.UTF_8)) {
                GSON.toJson(current, writer);
            }
            Files.move(temp, configPath, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (Exception e) {
            try {
                try (Writer writer = Files.newBufferedWriter(configPath, StandardCharsets.UTF_8)) {
                    GSON.toJson(current, writer);
                }
            } catch (Exception ignored) {
            }
        }
    }

    public void clamp() {
        if (menuKeyCode <= 0) {
            menuKeyCode = GLFW.GLFW_KEY_LEFT_SHIFT;
        }
        if (menuKeyName == null || menuKeyName.isBlank()) {
            menuKeyName = "key.keyboard.left.shift";
        }
        particleDensityPercent = Math.max(5, Math.min(100, particleDensityPercent));
        entityMaxDistance = Math.max(24, Math.min(128, entityMaxDistance));
        blockEntityMaxDistance = Math.max(20, Math.min(96, blockEntityMaxDistance));
        unfocusedFpsCap = Math.max(0, Math.min(60, unfocusedFpsCap));
    }
}
