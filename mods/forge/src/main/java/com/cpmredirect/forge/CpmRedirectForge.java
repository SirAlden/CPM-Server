package com.cpmredirect.forge;

import com.cpmredirect.common.CpmRedirectConfig;
import net.minecraftforge.fml.common.Mod;

/**
 * Forge entrypoint for CPM Redirect (compatible with Forge 1.16.5 - 1.21.x).
 */
@Mod("cpm_redirect")
public class CpmRedirectForge {
    public CpmRedirectForge() {
        CpmRedirectConfig.ConfigData cfg = CpmRedirectConfig.get();
        CpmRedirectConfig.log("[CPM-Redirect/Forge] Initialized. Target URL: " + cfg.redirectUrl);
    }
}
