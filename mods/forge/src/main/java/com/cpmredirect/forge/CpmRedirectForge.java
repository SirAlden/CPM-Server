package com.cpmredirect.forge;

import com.cpmredirect.common.CpmRedirectConfig;
import net.minecraftforge.fml.common.Mod;

/**
 * Forge entrypoint for CPM Custom Backend (compatible with Forge 1.18.1 - 26.x+).
 */
@Mod("cpm_custom_backend")
public class CpmRedirectForge {
    public CpmRedirectForge() {
        CpmRedirectConfig.ConfigData cfg = CpmRedirectConfig.get();
        CpmRedirectConfig.log("[CPM-Custom-Backend/Forge] Initialized. Target URL: " + cfg.redirectUrl);
    }
}
