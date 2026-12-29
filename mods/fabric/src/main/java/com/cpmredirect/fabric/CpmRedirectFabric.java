package com.cpmredirect.fabric;

import com.cpmredirect.common.CpmRedirectConfig;
import net.fabricmc.api.ModInitializer;
import net.fabricmc.loader.api.FabricLoader;

/**
 * Fabric & Quilt entrypoint for CPM Custom Backend.
 */
public class CpmRedirectFabric implements ModInitializer {
    @Override
    public void onInitialize() {
        CpmRedirectConfig.setConfigPath(
                FabricLoader.getInstance().getConfigDir().resolve("cpm-custom-backend.properties")
        );
        CpmRedirectConfig.ConfigData cfg = CpmRedirectConfig.get();
        CpmRedirectConfig.log("[CPM-Custom-Backend/Fabric] Initialized. Target URL: " + cfg.redirectUrl);
    }
}
