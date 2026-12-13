package com.panlauncher.client;

import net.minecraft.client.MinecraftClient;
import net.minecraft.client.gui.DrawContext;
import net.minecraft.client.render.RenderTickCounter;
import net.minecraft.entity.player.PlayerEntity;

public final class PanHudRenderer {
    private static long lastFrameNs = System.nanoTime();
    private static double smoothedFrameMs = 1.0;
    private static int cachedFps = -1;
    private static long cachedFrameTenths = -1;
    private static int cachedX = Integer.MIN_VALUE;
    private static int cachedY = Integer.MIN_VALUE;
    private static int cachedZ = Integer.MIN_VALUE;
    private static int cachedFlagsSig = -1;
    private static String cachedFpsLine = "PAN 0 FPS";
    private static String cachedCoordLine = "";

    private PanHudRenderer() {
    }

    public static void render(DrawContext context, RenderTickCounter tickCounter) {
        PanClientConfig cfg = PanClientConfig.get();
        if (!cfg.enabled || (!cfg.showFpsHud && !cfg.showFrametimeHud && !cfg.showCoordsHud)) {
            return;
        }
        MinecraftClient client = MinecraftClient.getInstance();
        if (client == null || client.options.hudHidden) {
            return;
        }

        long nowNs = System.nanoTime();
        double deltaMs = (nowNs - lastFrameNs) / 1_000_000.0;
        lastFrameNs = nowNs;
        if (deltaMs > 0.05 && deltaMs < 1000.0) {
            smoothedFrameMs = (smoothedFrameMs * 0.88) + (deltaMs * 0.12);
        }

        if (cfg.showFpsHud || cfg.showFrametimeHud) {
            int fps = client.getCurrentFps();
            long tenths = Math.max(1L, Math.round(smoothedFrameMs * 10.0));
            int sig = (cfg.showFpsHud ? 1 : 0) | (cfg.showFrametimeHud ? 2 : 0);
            if (fps != cachedFps || tenths != cachedFrameTenths || sig != cachedFlagsSig) {
                cachedFps = fps;
                cachedFrameTenths = tenths;
                cachedFlagsSig = sig;
                if (cfg.showFpsHud && cfg.showFrametimeHud) {
                    cachedFpsLine = "PAN " + fps + " FPS · " + (tenths / 10L) + "." + (tenths % 10L) + " ms";
                } else if (cfg.showFpsHud) {
                    cachedFpsLine = "PAN " + fps + " FPS";
                } else {
                    cachedFpsLine = "PAN " + (tenths / 10L) + "." + (tenths % 10L) + " ms";
                }
            }
            int w = client.textRenderer.getWidth(cachedFpsLine);
            if (cfg.fastHudBatching) {
                context.fill(6, 6, 14 + w, 19, 0x7A120D08);
            }
            context.drawTextWithShadow(client.textRenderer, cachedFpsLine, 10, 9, 0xFFF0B23A);
        }

        if (cfg.showCoordsHud && client.player != null) {
            PlayerEntity p = client.player;
            int x = p.getBlockX();
            int y = p.getBlockY();
            int z = p.getBlockZ();
            if (x != cachedX || y != cachedY || z != cachedZ) {
                cachedX = x;
                cachedY = y;
                cachedZ = z;
                cachedCoordLine = "XYZ " + x + " / " + y + " / " + z;
            }
            int yPos = (cfg.showFpsHud || cfg.showFrametimeHud) ? 23 : 9;
            int w = client.textRenderer.getWidth(cachedCoordLine);
            if (cfg.fastHudBatching) {
                context.fill(6, yPos - 3, 14 + w, yPos + 10, 0x7A120D08);
            }
            context.drawTextWithShadow(client.textRenderer, cachedCoordLine, 10, yPos, 0xFFEADBC4);
        }
    }
}
