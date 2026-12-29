package com.cpmredirect.common.cpm;

import com.tom.cpm.api.CPMPlugin;
import com.tom.cpm.api.ICPMPlugin;
import com.tom.cpm.api.IClientAPI;
import com.tom.cpm.api.ICommonAPI;

/**
 * Official CPM Plugin entrypoint for CPM Custom Backend.
 *
 * - Discovered automatically on Forge & NeoForge via @CPMPlugin.
 * - Registered on Fabric & Quilt via the "cpmapi" entrypoint in fabric.mod.json.
 */
@CPMPlugin
public class CpmRedirectCpmPlugin implements ICPMPlugin {
    @Override
    public void initClient(IClientAPI api) {
        CpmPluginBridge.initClient(api);
    }

    @Override
    public void initCommon(ICommonAPI api) {
        CpmPluginBridge.initCommon(api);
    }

    @Override
    public String getOwnerModId() {
        return "cpm_custom_backend";
    }
}
