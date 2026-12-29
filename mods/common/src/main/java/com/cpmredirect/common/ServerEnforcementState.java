package com.cpmredirect.common;

import java.util.List;

/**
 * Holds the temporary server-enforced paste URL override (or force-disable state)
 * on the client side. Cleared automatically when the player disconnects from the server.
 */
public final class ServerEnforcementState {
    private static volatile OverrideEntry activeOverride = null;
    private static volatile boolean cpmForceDisabled = false;
    private static volatile String disableReason = "";

    private ServerEnforcementState() {}

    public static final class OverrideEntry {
        public final String redirectUrl;
        public final String fallbackUrl;
        public final List<String> matchUrls;

        public OverrideEntry(String redirectUrl, String fallbackUrl, List<String> matchUrls) {
            this.redirectUrl = CpmRedirectConfig.normalizeBaseUrl(
                    redirectUrl,
                    CpmRedirectConfig.DEFAULT_PRIMARY_URL
            );
            this.fallbackUrl = CpmRedirectConfig.normalizeBaseUrl(
                    fallbackUrl,
                    this.redirectUrl
            );
            this.matchUrls = matchUrls;
        }
    }

    public static boolean applyOverride(String redirectUrl, String fallbackUrl, List<String> matchUrls) {
        String normalized = CpmRedirectConfig.normalizeBaseUrl(redirectUrl, "");
        if (normalized.isEmpty() || (!normalized.startsWith("http://") && !normalized.startsWith("https://"))) {
            CpmRedirectConfig.log("[CPM-Custom-Backend] Ignored invalid server-enforced URL: " + redirectUrl);
            return false;
        }

        String normalizedFallback = CpmRedirectConfig.normalizeBaseUrl(fallbackUrl, normalized);
        if (!normalizedFallback.startsWith("http://") && !normalizedFallback.startsWith("https://")) {
            normalizedFallback = normalized;
        }

        cpmForceDisabled = false;
        disableReason = "";
        activeOverride = new OverrideEntry(normalized, normalizedFallback, matchUrls);
        CpmRedirectConfig.log("[CPM-Custom-Backend] Applied server-enforced paste server: " + normalized
                + (normalizedFallback.equalsIgnoreCase(normalized) ? "" : " (fallback: " + normalizedFallback + ")"));
        return true;
    }

    /**
     * Force-disables CPM paste requests and custom model rendering for the current server session
     * (used when a server enforces a custom paste server and the client declined it via
     * allowServerEnforcement=false). Reverts automatically on disconnect.
     */
    public static void forceDisableCpm(String reason) {
        activeOverride = null;
        cpmForceDisabled = true;
        disableReason = (reason == null || reason.trim().isEmpty())
                ? "Server enforces a custom CPM paste server, but allowServerEnforcement is false."
                : reason.trim();
        CpmRedirectConfig.log("[CPM-Custom-Backend] Force-disabling CPM for this server session: " + disableReason
                + " (all CPM paste requests blocked; falling back to regular Minecraft skins until disconnect).");
    }

    public static void clearOverride() {
        boolean hadState = (activeOverride != null) || cpmForceDisabled;
        activeOverride = null;
        cpmForceDisabled = false;
        disableReason = "";
        if (hadState) {
            CpmRedirectConfig.log("[CPM-Custom-Backend] Cleared server enforcement state (reverted to local config and re-enabled CPM).");
        }
    }

    public static boolean isOverrideActive() {
        return activeOverride != null && !cpmForceDisabled;
    }

    public static boolean isCpmForceDisabled() {
        return cpmForceDisabled;
    }

    public static String getDisableReason() {
        return disableReason;
    }

    public static OverrideEntry getActiveEntry() {
        return activeOverride;
    }

    public static CpmRedirectConfig.ConfigData getOverride(CpmRedirectConfig.ConfigData local) {
        if (cpmForceDisabled) return null;
        OverrideEntry entry = activeOverride;
        if (entry == null) return null;

        List<String> matches = (entry.matchUrls != null && !entry.matchUrls.isEmpty())
                ? entry.matchUrls
                : local.matchUrls;

        return new CpmRedirectConfig.ConfigData(
                entry.redirectUrl,
                entry.fallbackUrl,
                matches,
                local.debugLogging,
                local.allowServerEnforcement,
                local.enforceServerRedirect,
                local.requireClientMod,
                local.onlyEnforceCpmClients,
                local.enforcementTimeoutSeconds,
                local.kickMessage
        );
    }
}
