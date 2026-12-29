package com.cpmredirect.common.mixin;

import com.cpmredirect.common.UrlRewriter;
import com.tom.cpm.shared.util.MojangAPI;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Pseudo;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/**
 * Rewrites PasteClient's base URL and fallback URL upon instantiation when a custom
 * redirectUrl is configured in config/cpm-custom-backend.properties.
 */
@Pseudo
@Mixin(targets = "com.tom.cpm.shared.paste.PasteClient", remap = false)
public abstract class PasteClientMixin {
    @Shadow(remap = false)
    private String url;

    @Shadow(remap = false)
    private String fallback;

    @Inject(
            method = "<init>(Lcom/tom/cpm/shared/util/MojangAPI;Ljava/lang/String;Ljava/lang/String;)V",
            at = @At("RETURN"),
            remap = false,
            require = 0
    )
    private void cpmRedirect$onConstruct(MojangAPI mojang, String url, String fallback, CallbackInfo ci) {
        this.url = UrlRewriter.rewriteBaseUrl(this.url, false);
        this.fallback = UrlRewriter.rewriteBaseUrl(this.fallback, true);
    }
}
