package com.tom.cpm.api;

/**
 * Compile-only stub for CPM's ICPMPlugin interface. Excluded from packaged JARs.
 */
public interface ICPMPlugin {
    void initClient(IClientAPI api);
    void initCommon(ICommonAPI api);
    String getOwnerModId();
}
