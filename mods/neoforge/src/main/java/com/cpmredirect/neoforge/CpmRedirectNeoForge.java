package com.cpmredirect.neoforge;

import com.cpmredirect.common.CpmRedirectConfig;
import net.neoforged.fml.common.Mod;

/**
 * NeoForge entrypoint for CPM Custom Backend (compatible with NeoForge 1.20.2 - 26.x+).
 */
@Mod("cpm_custom_backend")
public class CpmRedirectNeoForge {
    public CpmRedirectNeoForge() {
        CpmRedirectConfig.ConfigData cfg = CpmRedirectConfig.get();
        CpmRedirectConfig.log("[CPM-Custom-Backend/NeoForge] Initialized. Target URL: " + cfg.redirectUrl);
    }
}
