package com.panlauncher.client.mixin;

import com.panlauncher.client.PanClientConfig;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.option.InactivityFpsLimiter;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(InactivityFpsLimiter.class)
public abstract class InactivityFpsLimiterMixin {
    @Inject(method = "update", at = @At("RETURN"), cancellable = true, require = 0)
    private void panclient$capUnfocusedFps(CallbackInfoReturnable<Integer> cir) {
        PanClientConfig cfg = PanClientConfig.get();
        if (!cfg.enabled || cfg.unfocusedFpsCap <= 0) {
            return;
        }
        MinecraftClient client = MinecraftClient.getInstance();
        if (client != null && !client.isWindowFocused()) {
            cir.setReturnValue(Math.min(cir.getReturnValueI(), cfg.unfocusedFpsCap));
        }
    }
}
