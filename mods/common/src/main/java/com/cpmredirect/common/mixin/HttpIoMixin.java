package com.cpmredirect.common.mixin;

import com.cpmredirect.common.ServerEnforcementState;
import com.cpmredirect.common.UrlRewriter;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Pseudo;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.ModifyVariable;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Rewrites all HTTP requests passing through CPM's HTTPIO.createUrlConnection(...)
 * (including raw model downloads like https://paste.tom5454.com/raw/<id> and API calls).
 *
 * When CPM is force-disabled (because the connected server enforces a custom paste server
 * and this client has allowServerEnforcement=false), all CPM HTTP requests are blocked immediately.
 */
@Pseudo
@Mixin(targets = "com.tom.cpm.shared.io.HTTPIO", remap = false)
public abstract class HttpIoMixin {
    @Inject(
            method = "createUrlConnection(Ljava/net/URL;Z)Ljava/net/HttpURLConnection;",
            at = @At("HEAD"),
            cancellable = true,
            remap = false,
            require = 0
    )
    private static void cpmRedirect$blockIfDisabledWithFlag(
            URL url,
            boolean flag,
            CallbackInfoReturnable<HttpURLConnection> cir
    ) {
        if (ServerEnforcementState.isCpmForceDisabled()) {
            UrlRewriter.sneakyThrow(new IOException("CPM disabled: " + ServerEnforcementState.getDisableReason()));
        }
    }

    @Inject(
            method = "createUrlConnection(Ljava/net/URL;)Ljava/net/HttpURLConnection;",
            at = @At("HEAD"),
            cancellable = true,
            remap = false,
            require = 0
    )
    private static void cpmRedirect$blockIfDisabledSimple(
            URL url,
            CallbackInfoReturnable<HttpURLConnection> cir
    ) {
        if (ServerEnforcementState.isCpmForceDisabled()) {
            UrlRewriter.sneakyThrow(new IOException("CPM disabled: " + ServerEnforcementState.getDisableReason()));
        }
    }

    @ModifyVariable(
            method = "createUrlConnection(Ljava/net/URL;Z)Ljava/net/HttpURLConnection;",
            at = @At("HEAD"),
            argsOnly = true,
            index = 0,
            remap = false,
            require = 0
    )
    private static URL cpmRedirect$rewriteUrlWithFlag(URL url) {
        return UrlRewriter.rewriteUrl(url);
    }

    @ModifyVariable(
            method = "createUrlConnection(Ljava/net/URL;)Ljava/net/HttpURLConnection;",
            at = @At("HEAD"),
            argsOnly = true,
            index = 0,
            remap = false,
            require = 0
    )
    private static URL cpmRedirect$rewriteUrlSimple(URL url) {
        return UrlRewriter.rewriteUrl(url);
    }
}
