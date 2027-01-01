package com.panlauncher.client.mixin;

import com.panlauncher.client.PanClientConfig;
import com.panlauncher.client.util.FastMathLut;
import net.minecraft.util.math.MathHelper;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(MathHelper.class)
public abstract class FastMathMixin {
    @Inject(method = "sin(F)F", at = @At("HEAD"), cancellable = true, require = 0)
    private static void panclient$fastSin(float value, CallbackInfoReturnable<Float> cir) {
        PanClientConfig cfg = PanClientConfig.get();
        if (cfg.enabled && cfg.fastMath) {
            cir.setReturnValue(FastMathLut.sin(value));
        }
    }

    @Inject(method = "cos(F)F", at = @At("HEAD"), cancellable = true, require = 0)
    private static void panclient$fastCos(float value, CallbackInfoReturnable<Float> cir) {
        PanClientConfig cfg = PanClientConfig.get();
        if (cfg.enabled && cfg.fastMath) {
            cir.setReturnValue(FastMathLut.cos(value));
        }
    }
}
