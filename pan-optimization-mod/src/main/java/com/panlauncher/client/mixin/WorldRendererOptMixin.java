package com.panlauncher.client.mixin;

import com.panlauncher.client.PanClientConfig;
import net.minecraft.client.render.LightmapTextureManager;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(LightmapTextureManager.class)
public abstract class WorldRendererOptMixin {
    @Unique
    private long panclient$lastLightmapUpdateNs = 0L;

    @Inject(method = "update(F)V", at = @At("HEAD"), cancellable = true, require = 0)
    private void panclient$throttleLightmapUpload(float tickDelta, CallbackInfo ci) {
        PanClientConfig cfg = PanClientConfig.get();
        if (!cfg.enabled || !cfg.lightmapThrottle) {
            return;
        }
        long now = System.nanoTime();
        // Throttle full dynamic lightmap upload to 60 Hz (~16.6 ms) when uncapped at 500-2000+ FPS
        if ((now - this.panclient$lastLightmapUpdateNs) < 16_666_666L) {
            ci.cancel();
            return;
        }
        this.panclient$lastLightmapUpdateNs = now;
    }
}
