package com.cpmredirect.common.mixin;

import com.cpmredirect.common.ServerEnforcementState;
import com.tom.cpm.shared.definition.ModelDefinition;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Pseudo;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * When CPM is force-disabled for the current server session (because the server enforces
 * a custom paste server and this client declined it via allowServerEnforcement=false),
 * returns null for all player ModelDefinitions so Minecraft renders regular vanilla skins
 * with zero CPM custom model support until the player disconnects.
 */
@Pseudo
@Mixin(targets = "com.tom.cpm.shared.config.Player", remap = false)
public abstract class PlayerModelMixin {
    @Inject(
            method = "getModelDefinition()Lcom/tom/cpm/shared/definition/ModelDefinition;",
            at = @At("HEAD"),
            cancellable = true,
            remap = false,
            require = 0
    )
    private void cpmRedirect$disableModelDefinition(CallbackInfoReturnable<ModelDefinition> cir) {
        if (ServerEnforcementState.isCpmForceDisabled()) {
            cir.setReturnValue(null);
        }
    }

    @Inject(
            method = "getModelDefinition0()Lcom/tom/cpm/shared/definition/ModelDefinition;",
            at = @At("HEAD"),
            cancellable = true,
            remap = false,
            require = 0
    )
    private void cpmRedirect$disableModelDefinition0(CallbackInfoReturnable<ModelDefinition> cir) {
        if (ServerEnforcementState.isCpmForceDisabled()) {
            cir.setReturnValue(null);
        }
    }
}
