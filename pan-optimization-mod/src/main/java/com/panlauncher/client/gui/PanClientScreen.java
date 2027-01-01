package com.panlauncher.client.gui;

import com.panlauncher.client.PanClientConfig;
import com.panlauncher.client.PanClientMod;
import net.minecraft.client.gui.DrawContext;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.widget.ButtonWidget;
import net.minecraft.text.Text;
import org.lwjgl.glfw.GLFW;

public final class PanClientScreen extends Screen {
    private final Screen parent;
    private boolean capturingKey = false;
    private ButtonWidget keybindButton;

    public PanClientScreen(Screen parent) {
        super(Text.translatable("screen.panclient.title"));
        this.parent = parent;
    }

    @Override
    protected void init() {
        PanClientConfig cfg = PanClientConfig.get();
        int leftColX = (this.width / 2) - 165;
        int rightColX = (this.width / 2) + 5;
        int btnW = 160;
        int btnH = 18;
        int topY = 38;
        int step = 21;

        this.keybindButton = ButtonWidget.builder(keybindLabel(), btn -> {
            this.capturingKey = !this.capturingKey;
            btn.setMessage(keybindLabel());
        }).dimensions(leftColX, topY, 214, btnH).build();
        this.addDrawableChild(this.keybindButton);

        this.addDrawableChild(ButtonWidget.builder(Text.translatable("screen.panclient.reset_shift"), btn -> {
            this.capturingKey = false;
            PanClientMod.rebindMenuKey(this.client, GLFW.GLFW_KEY_LEFT_SHIFT);
            this.keybindButton.setMessage(keybindLabel());
        }).dimensions(leftColX + 220, topY, 110, btnH).build());

        int r1 = topY + step + 3;
        this.addDrawableChild(ButtonWidget.builder(boolText("Pan Client", cfg.enabled), btn -> {
            cfg.enabled = !cfg.enabled;
            PanClientConfig.save();
            btn.setMessage(boolText("Pan Client", cfg.enabled));
        }).dimensions(leftColX, r1, btnW, btnH).build());

        this.addDrawableChild(ButtonWidget.builder(boolText("FastMath LUT", cfg.fastMath), btn -> {
            cfg.fastMath = !cfg.fastMath;
            PanClientConfig.save();
            btn.setMessage(boolText("FastMath LUT", cfg.fastMath));
        }).dimensions(rightColX, r1, btnW, btnH).build());

        int r2 = r1 + step;
        this.addDrawableChild(ButtonWidget.builder(boolText("Recorte partículas", cfg.particleCulling), btn -> {
            cfg.particleCulling = !cfg.particleCulling;
            PanClientConfig.save();
            btn.setMessage(boolText("Recorte partículas", cfg.particleCulling));
        }).dimensions(leftColX, r2, btnW, btnH).build());

        this.addDrawableChild(ButtonWidget.builder(Text.literal("Densidad part.: " + cfg.particleDensityPercent + "%"), btn -> {
            int next = cfg.particleDensityPercent + 15;
            if (next > 100) next = 10;
            cfg.particleDensityPercent = next;
            PanClientConfig.save();
            btn.setMessage(Text.literal("Densidad part.: " + cfg.particleDensityPercent + "%"));
        }).dimensions(rightColX, r2, btnW, btnH).build());

        int r3 = r2 + step;
        this.addDrawableChild(ButtonWidget.builder(boolText("Culling entidades", cfg.entityCulling), btn -> {
            cfg.entityCulling = !cfg.entityCulling;
            PanClientConfig.save();
            btn.setMessage(boolText("Culling entidades", cfg.entityCulling));
        }).dimensions(leftColX, r3, btnW, btnH).build());

        this.addDrawableChild(ButtonWidget.builder(boolText("Sombras off (+FPS)", cfg.entityShadowDisable), btn -> {
            cfg.entityShadowDisable = !cfg.entityShadowDisable;
            PanClientConfig.save();
            btn.setMessage(boolText("Sombras off (+FPS)", cfg.entityShadowDisable));
        }).dimensions(rightColX, r3, btnW, btnH).build());

        int r4 = r3 + step;
        this.addDrawableChild(ButtonWidget.builder(Text.literal("Dist. entidades: " + cfg.entityMaxDistance + " m"), btn -> {
            int next = cfg.entityMaxDistance + 16;
            if (next > 128) next = 32;
            cfg.entityMaxDistance = next;
            PanClientConfig.save();
            btn.setMessage(Text.literal("Dist. entidades: " + cfg.entityMaxDistance + " m"));
        }).dimensions(leftColX, r4, btnW, btnH).build());

        this.addDrawableChild(ButtonWidget.builder(boolText("Lightmap 60Hz", cfg.lightmapThrottle), btn -> {
            cfg.lightmapThrottle = !cfg.lightmapThrottle;
            PanClientConfig.save();
            btn.setMessage(boolText("Lightmap 60Hz", cfg.lightmapThrottle));
        }).dimensions(rightColX, r4, btnW, btnH).build());

        int r5 = r4 + step;
        this.addDrawableChild(ButtonWidget.builder(boolText("Culling cofres/carteles", cfg.blockEntityCulling), btn -> {
            cfg.blockEntityCulling = !cfg.blockEntityCulling;
            PanClientConfig.save();
            btn.setMessage(boolText("Culling cofres/carteles", cfg.blockEntityCulling));
        }).dimensions(leftColX, r5, btnW, btnH).build());

        this.addDrawableChild(ButtonWidget.builder(Text.literal("Dist. bloques-ent.: " + cfg.blockEntityMaxDistance + " m"), btn -> {
            int next = cfg.blockEntityMaxDistance + 12;
            if (next > 96) next = 24;
            cfg.blockEntityMaxDistance = next;
            PanClientConfig.save();
            btn.setMessage(Text.literal("Dist. bloques-ent.: " + cfg.blockEntityMaxDistance + " m"));
        }).dimensions(rightColX, r5, btnW, btnH).build());

        int r6 = r5 + step;
        this.addDrawableChild(ButtonWidget.builder(boolText("HUD FPS + ms", cfg.showFpsHud), btn -> {
            cfg.showFpsHud = !cfg.showFpsHud;
            cfg.showFrametimeHud = cfg.showFpsHud;
            PanClientConfig.save();
            btn.setMessage(boolText("HUD FPS + ms", cfg.showFpsHud));
        }).dimensions(leftColX, r6, btnW, btnH).build());

        this.addDrawableChild(ButtonWidget.builder(Text.literal("FPS segundo plano: " + (cfg.unfocusedFpsCap == 0 ? "Libre" : cfg.unfocusedFpsCap)), btn -> {
            int next = cfg.unfocusedFpsCap == 0 ? 15 : cfg.unfocusedFpsCap + 15;
            if (next > 60) next = 0;
            cfg.unfocusedFpsCap = next;
            PanClientConfig.save();
            btn.setMessage(Text.literal("FPS segundo plano: " + (cfg.unfocusedFpsCap == 0 ? "Libre" : cfg.unfocusedFpsCap)));
        }).dimensions(rightColX, r6, btnW, btnH).build());

        int r7 = r6 + step;
        this.addDrawableChild(ButtonWidget.builder(boolText("HUD Coordenadas", cfg.showCoordsHud), btn -> {
            cfg.showCoordsHud = !cfg.showCoordsHud;
            PanClientConfig.save();
            btn.setMessage(boolText("HUD Coordenadas", cfg.showCoordsHud));
        }).dimensions(leftColX, r7, btnW, btnH).build());

        this.addDrawableChild(ButtonWidget.builder(boolText("ToggleSprint", cfg.toggleSprint), btn -> {
            cfg.toggleSprint = !cfg.toggleSprint;
            PanClientConfig.save();
            btn.setMessage(boolText("ToggleSprint", cfg.toggleSprint));
        }).dimensions(rightColX, r7, btnW, btnH).build());

        this.addDrawableChild(ButtonWidget.builder(Text.literal("Guardar y volver"), btn -> close())
                .dimensions((this.width / 2) - 90, r7 + step + 6, 180, btnH)
                .build());
    }

    private Text keybindLabel() {
        if (this.capturingKey) {
            return Text.translatable("screen.panclient.press_key");
        }
        return Text.translatable("screen.panclient.keybind", PanClientMod.getCurrentKeyDisplayName());
    }

    private static Text boolText(String label, boolean value) {
        return Text.literal(label + ": " + (value ? "ON" : "OFF"));
    }

    @Override
    public boolean keyPressed(int keyCode, int scanCode, int modifiers) {
        if (this.capturingKey) {
            this.capturingKey = false;
            if (keyCode != GLFW.GLFW_KEY_ESCAPE) {
                PanClientMod.rebindMenuKey(this.client, keyCode);
            }
            if (this.keybindButton != null) {
                this.keybindButton.setMessage(keybindLabel());
            }
            return true;
        }
        return super.keyPressed(keyCode, scanCode, modifiers);
    }

    @Override
    public void renderBackground(DrawContext context, int mouseX, int mouseY, float delta) {
        context.fillGradient(0, 0, this.width, this.height, 0xBA0E0906, 0xD2080504);
    }

    @Override
    public void render(DrawContext context, int mouseX, int mouseY, float delta) {
        super.render(context, mouseX, mouseY, delta);
        context.drawCenteredTextWithShadow(this.textRenderer, this.title, this.width / 2, 12, 0xFFF0B23A);
        context.drawCenteredTextWithShadow(
                this.textRenderer,
                Text.literal("Máximo rendimiento (+1000 FPS) sin recortar distancia de visión"),
                this.width / 2,
                24,
                0xFFD6C4AF
        );
    }

    @Override
    public void close() {
        PanClientConfig.save();
        if (this.client != null) {
            this.client.setScreen(this.parent);
        }
    }
}
