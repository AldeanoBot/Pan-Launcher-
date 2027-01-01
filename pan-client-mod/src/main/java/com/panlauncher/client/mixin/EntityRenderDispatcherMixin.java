package com.panlauncher.client.mixin;

import com.panlauncher.client.PanClientConfig;
import net.minecraft.client.render.Frustum;
import net.minecraft.client.render.VertexConsumerProvider;
import net.minecraft.client.render.entity.EntityRenderDispatcher;
import net.minecraft.client.util.math.MatrixStack;
import net.minecraft.entity.Entity;
import net.minecraft.entity.ItemEntity;
import net.minecraft.entity.player.PlayerEntity;
import net.minecraft.world.WorldView;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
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
        double distSq = dx * dx + dy * dy + dz * dz;
        double maxDist = (double) cfg.entityMaxDistance;
        if (cfg.distantItemCulling && entity instanceof ItemEntity) {
            maxDist = Math.min(maxDist, Math.max(20.0, maxDist * 0.5));
        }
        if (distSq > (maxDist * maxDist)) {
            cir.setReturnValue(false);
        }
    }

    @Inject(
            method = "renderShadow",
            at = @At("HEAD"),
            cancellable = true,
            require = 0
    )
    private static void panclient$skipEntityShadows(
            MatrixStack matrices,
            VertexConsumerProvider vertexConsumers,
            Entity entity,
            float opacity,
            float tickDelta,
            WorldView world,
            float radius,
            CallbackInfo ci
    ) {
        PanClientConfig cfg = PanClientConfig.get();
        if (cfg.enabled && cfg.entityShadowDisable) {
            ci.cancel();
        }
    }
}
