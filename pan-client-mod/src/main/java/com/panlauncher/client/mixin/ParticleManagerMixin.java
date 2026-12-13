package com.panlauncher.client.mixin;

import com.panlauncher.client.PanClientConfig;
import com.panlauncher.client.PanClientMod;
import net.minecraft.client.particle.Particle;
import net.minecraft.client.particle.ParticleManager;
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
        if (!cfg.enabled || !cfg.particleCulling || cfg.particleDensityPercent >= 100) {
            return;
        }
        if (!PanClientMod.shouldSpawnParticle(cfg.particleDensityPercent)) {
            cir.setReturnValue(null);
        }
    }
}
