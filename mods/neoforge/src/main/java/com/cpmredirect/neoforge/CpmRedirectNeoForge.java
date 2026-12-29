package com.cpmredirect.neoforge;

import com.cpmredirect.common.CpmRedirectConfig;
import net.neoforged.fml.common.Mod;

/**
 * NeoForge entrypoint for CPM Redirect (compatible with NeoForge 1.20.2 - 1.21.x+).
 */
@Mod("cpm_redirect")
public class CpmRedirectNeoForge {
    public CpmRedirectNeoForge() {
        CpmRedirectConfig.ConfigData cfg = CpmRedirectConfig.get();
        CpmRedirectConfig.log("[CPM-Redirect/NeoForge] Initialized. Target URL: " + cfg.redirectUrl);
    }
}
