package com.cpmredirect.common.mixin;

import com.cpmredirect.common.cpm.CpmPluginBridge;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Pseudo;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * Hooks CPM's shared NetHandler lifecycle methods so server paste enforcement triggers
 * automatically on join and clears cleanly on disconnect across all loaders & MC versions.
 */
@Pseudo
@Mixin(targets = "com.tom.cpm.shared.network.NetHandler", remap = false)
public abstract class NetHandlerMixin {
    @Inject(method = "onLogOut()V", at = @At("HEAD"), remap = false, require = 0)
    private void cpmRedirect$onClientLogOut(CallbackInfo ci) {
        CpmPluginBridge.onClientDisconnected();
    }

    @Inject(method = "onLogOut(Ljava/lang/Object;)V", at = @At("HEAD"), remap = false, require = 0)
    private void cpmRedirect$onServerPlayerLogOut(Object player, CallbackInfo ci) {
        CpmPluginBridge.onServerPlayerQuit(player);
    }

    @Inject(method = "onJoin(Ljava/lang/Object;)V", at = @At("TAIL"), remap = false, require = 0)
    private void cpmRedirect$onServerJoin(Object player, CallbackInfo ci) {
        CpmPluginBridge.onServerPlayerJoined(player);
    }

    @Inject(method = "onPlayerJoined(Ljava/lang/Object;)V", at = @At("TAIL"), remap = false, require = 0)
    private void cpmRedirect$onServerPlayerJoined(Object player, CallbackInfo ci) {
        CpmPluginBridge.onServerPlayerJoined(player);
    }

    @Inject(method = "onLogin()V", at = @At("TAIL"), remap = false, require = 0)
    private void cpmRedirect$onClientLogin(CallbackInfo ci) {
        CpmPluginBridge.onClientConnected();
    }
}
