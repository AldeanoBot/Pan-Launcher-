package com.panlauncher.client.mixin;

import com.panlauncher.client.PanClientConfig;
import com.panlauncher.client.PanClientMod;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.particle.Particle;
import net.minecraft.client.particle.ParticleManager;
import net.minecraft.client.render.Camera;
import net.minecraft.particle.ParticleEffect;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(ParticleManager.class)
public abstract class ParticleManagerMixin {
    @Inject(
            method = "addParticle(Lnet/minecraft/particle/ParticleEffect;DDDDDD)Lnet/minecraft/client/particle/Particle;",
            at = @At("HEAD"),
            cancellable = true,
            require = 0
    )
    private void panclient$throttleParticles(
            ParticleEffect parameters,
            double x,
            double y,
            double z,
            double velocityX,
            double velocityY,
            double velocityZ,
            CallbackInfoReturnable<Particle> cir
    ) {
        PanClientConfig cfg = PanClientConfig.get();
        if (!cfg.enabled || !cfg.particleCulling) {
            return;
        }
        MinecraftClient client = MinecraftClient.getInstance();
        if (client != null && client.gameRenderer != null) {
            Camera cam = client.gameRenderer.getCamera();
            if (cam != null) {
                double dx = x - cam.getPos().x;
                double dy = y - cam.getPos().y;
                double dz = z - cam.getPos().z;
                if ((dx * dx + dy * dy + dz * dz) > 2304.0) { // > 48 blocks away
                    cir.setReturnValue(null);
                    return;
                }
            }
        }
        if (cfg.particleDensityPercent < 100 && !PanClientMod.shouldSpawnParticle(cfg.particleDensityPercent)) {
            cir.setReturnValue(null);
        }
    }
}
