package com.panlauncher.client;

import com.panlauncher.client.gui.PanClientScreen;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.keybinding.v1.KeyBindingHelper;
import net.fabricmc.fabric.api.client.rendering.v1.HudRenderCallback;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.option.KeyBinding;
import net.minecraft.client.util.InputUtil;
import org.lwjgl.glfw.GLFW;

import java.util.concurrent.atomic.AtomicInteger;

public final class PanClientMod implements ClientModInitializer {
    private static KeyBinding menuKeyBinding;
    private static boolean syncedInitialKey = false;
    private static boolean rawKeyWasDown = false;
    private static final AtomicInteger PARTICLE_COUNTER = new AtomicInteger(0);

    @Override
    public void onInitializeClient() {
        try {
            // Keep render thread scheduling deterministic without starving chunk builders
            Thread.currentThread().setPriority(Math.min(Thread.MAX_PRIORITY, Thread.NORM_PRIORITY + 2));
        } catch (SecurityException ignored) {
        }

        PanClientConfig.init(FabricLoader.getInstance().getGameDir());

        PanClientConfig cfg = PanClientConfig.get();
        int initialCode = cfg.menuKeyCode > 0 ? cfg.menuKeyCode : GLFW.GLFW_KEY_LEFT_SHIFT;

        menuKeyBinding = KeyBindingHelper.registerKeyBinding(new KeyBinding(
                "key.panclient.open_menu",
                InputUtil.Type.KEYSYM,
                initialCode,
                "category.panclient.general"
        ));

        HudRenderCallback.EVENT.register(PanHudRenderer::render);

        ClientTickEvents.END_CLIENT_TICK.register(client -> {
            if (client == null) {
                return;
            }
            syncBoundKeyWithConfig(client);

            boolean opened = false;
            while (menuKeyBinding.wasPressed()) {
                opened = true;
            }

            // Fallback edge trigger when bound to a key shared with vanilla Controls (e.g., Left Shift = Sneak)
            PanClientConfig activeCfg = PanClientConfig.get();
            if (!opened && client.currentScreen == null && client.getWindow() != null && activeCfg.menuKeyCode > 0) {
                boolean isDownNow = InputUtil.isKeyPressed(client.getWindow().getHandle(), activeCfg.menuKeyCode);
                if (isDownNow && !rawKeyWasDown && isSharedVanillaBinding(client, activeCfg.menuKeyCode)) {
                    opened = true;
                }
                rawKeyWasDown = isDownNow;
            } else {
                rawKeyWasDown = client.getWindow() != null && activeCfg.menuKeyCode > 0
                        && InputUtil.isKeyPressed(client.getWindow().getHandle(), activeCfg.menuKeyCode);
            }

            if (opened && client.currentScreen == null) {
                client.setScreen(new PanClientScreen(null));
            }

            if (activeCfg.enabled && activeCfg.toggleSprint && client.player != null && client.currentScreen == null) {
                if (client.options.forwardKey.isPressed()
                        && !client.player.isSneaking()
                        && !client.player.isUsingItem()
                        && !client.player.horizontalCollision) {
                    client.player.setSprinting(true);
                }
            }
        });
    }

    private static boolean isSharedVanillaBinding(MinecraftClient client, int keyCode) {
        if (client == null || client.options == null) {
            return false;
        }
        InputUtil.Key sneakKey = KeyBindingHelper.getBoundKeyOf(client.options.sneakKey);
        return sneakKey != null && sneakKey.getCategory() == InputUtil.Type.KEYSYM && sneakKey.getCode() == keyCode;
    }

    private static void syncBoundKeyWithConfig(MinecraftClient client) {
        if (menuKeyBinding == null) {
            return;
        }
        PanClientConfig cfg = PanClientConfig.get();
        if (!syncedInitialKey) {
            syncedInitialKey = true;
            try {
                InputUtil.Key savedKey = (cfg.menuKeyName != null && !cfg.menuKeyName.isBlank())
                        ? InputUtil.fromTranslationKey(cfg.menuKeyName)
                        : InputUtil.Type.KEYSYM.createFromCode(cfg.menuKeyCode);
                if (savedKey != null && savedKey.getCode() > 0) {
                    menuKeyBinding.setBoundKey(savedKey);
                    KeyBinding.updateKeysByCode();
                }
            } catch (Exception ignored) {
            }
            return;
        }

        // Persist keybind changes made inside Minecraft's native Controls menu back to config/pan-client.json
        InputUtil.Key bound = KeyBindingHelper.getBoundKeyOf(menuKeyBinding);
        if (bound != null && bound.getCategory() == InputUtil.Type.KEYSYM) {
            int boundCode = bound.getCode();
            String boundName = bound.getTranslationKey();
            if (boundCode > 0 && (boundCode != cfg.menuKeyCode || !boundName.equals(cfg.menuKeyName))) {
                cfg.menuKeyCode = boundCode;
                cfg.menuKeyName = boundName;
                PanClientConfig.save();
            }
        }
    }

    public static void rebindMenuKey(MinecraftClient client, int keyCode) {
        if (keyCode <= 0) {
            return;
        }
        InputUtil.Key newKey = InputUtil.Type.KEYSYM.createFromCode(keyCode);
        PanClientConfig cfg = PanClientConfig.get();
        cfg.menuKeyCode = keyCode;
        cfg.menuKeyName = newKey.getTranslationKey();
        PanClientConfig.save();

        if (menuKeyBinding != null) {
            menuKeyBinding.setBoundKey(newKey);
            KeyBinding.updateKeysByCode();
            if (client != null && client.options != null) {
                client.options.write();
            }
        }
    }

    public static String getCurrentKeyDisplayName() {
        if (menuKeyBinding != null) {
            return menuKeyBinding.getBoundKeyLocalizedText().getString();
        }
        return PanClientConfig.get().menuKeyCode == GLFW.GLFW_KEY_LEFT_SHIFT
                ? "Shift Izquierdo"
                : String.valueOf(PanClientConfig.get().menuKeyCode);
    }

    public static boolean shouldSpawnParticle(int densityPercent) {
        if (densityPercent >= 100) {
            return true;
        }
        int step = (PARTICLE_COUNTER.getAndIncrement() & 0x7FFFFFFF) % 100;
        return step < densityPercent;
    }
}
