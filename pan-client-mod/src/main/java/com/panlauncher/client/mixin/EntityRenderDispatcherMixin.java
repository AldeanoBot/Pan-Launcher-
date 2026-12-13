package com.panlauncher.client.mixin;

import com.panlauncher.client.PanClientConfig;
import net.minecraft.client.render.Frustum;
import net.minecraft.client.render.entity.EntityRenderDispatcher;
import net.minecraft.entity.Entity;
import net.minecraft.entity.player.PlayerEntity;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(EntityRenderDispatcher.class)
public abstract class EntityRenderDispatcherMixin {
    @Inject(
            method = "shouldRender",
            at = @At("HEAD"),
            cancellable = true,
            require = 0
    )
    private <E extends Entity> void panclient$cullDistantEntities(
            E entity,
            Frustum frustum,
            double x,
            double y,
            double z,
            CallbackInfoReturnable<Boolean> cir
    ) {
        PanClientConfig cfg = PanClientConfig.get();
        if (!cfg.enabled || !cfg.entityCulling || entity instanceof PlayerEntity || entity.isGlowing()) {
            return;
        }
        double dx = entity.getX() - x;
        double dy = entity.getY() - y;
        double dz = entity.getZ() - z;
        double maxDistSq = (double) cfg.entityMaxDistance * (double) cfg.entityMaxDistance;
        if ((dx * dx + dy * dy + dz * dz) > maxDistSq) {
            cir.setReturnValue(false);
        }
    }
}
