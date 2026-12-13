package com.panlauncher.client.mixin;

import com.panlauncher.client.PanClientConfig;
import net.minecraft.block.entity.BlockEntity;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.render.Camera;
import net.minecraft.client.render.VertexConsumerProvider;
import net.minecraft.client.render.block.entity.BlockEntityRenderDispatcher;
import net.minecraft.client.util.math.MatrixStack;
import net.minecraft.util.math.BlockPos;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(BlockEntityRenderDispatcher.class)
public abstract class BlockEntityRenderDispatcherMixin {
    @Inject(
            method = "render(Lnet/minecraft/block/entity/BlockEntity;FLnet/minecraft/client/util/math/MatrixStack;Lnet/minecraft/client/render/VertexConsumerProvider;)V",
            at = @At("HEAD"),
            cancellable = true,
            require = 0
    )
    private <E extends BlockEntity> void panclient$cullDistantBlockEntities(
            E blockEntity,
            float tickDelta,
            MatrixStack matrices,
            VertexConsumerProvider vertexConsumers,
            CallbackInfo ci
    ) {
        PanClientConfig cfg = PanClientConfig.get();
        if (!cfg.enabled || !cfg.blockEntityCulling) {
            return;
        }
        MinecraftClient client = MinecraftClient.getInstance();
        if (client == null || client.gameRenderer == null) {
            return;
        }
        Camera camera = client.gameRenderer.getCamera();
        if (camera == null) {
            return;
        }
        BlockPos pos = blockEntity.getPos();
        double dx = (pos.getX() + 0.5) - camera.getPos().x;
        double dy = (pos.getY() + 0.5) - camera.getPos().y;
        double dz = (pos.getZ() + 0.5) - camera.getPos().z;
        double maxDistSq = (double) cfg.blockEntityMaxDistance * (double) cfg.blockEntityMaxDistance;
        if ((dx * dx + dy * dy + dz * dz) > maxDistSq) {
            ci.cancel();
        }
    }
}
