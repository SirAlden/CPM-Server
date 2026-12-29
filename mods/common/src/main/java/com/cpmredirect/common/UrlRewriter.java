package com.cpmredirect.common;

import java.io.IOException;
import java.net.MalformedURLException;
import java.net.URI;
import java.net.URL;

/**
 * Pure-Java URL rewriter used by both PasteClientMixin and HttpIoMixin.
 * When redirectUrl is left at the stock CPM default, all URLs pass through unchanged.
 */
public final class UrlRewriter {
    private UrlRewriter() {}

    /**
     * Throws an IOException if CPM has been force-disabled for the current server session
     * (when the server enforces a custom paste server and the client declined it).
     */
    public static void ensureNotForceDisabled() throws IOException {
        if (ServerEnforcementState.isCpmForceDisabled()) {
            throw new IOException("CPM disabled: " + ServerEnforcementState.getDisableReason());
        }
    }

    /**
     * Helper used by Mixin injectors on methods that declare `throws IOException`
     * so CPM's own IOException handlers catch it cleanly without crashing.
     */
    @SuppressWarnings("unchecked")
    public static <T extends Throwable> void sneakyThrow(Throwable t) throws T {
        throw (T) t;
    }

    /**
     * Rewrites a base URL (e.g. PasteClient's primary or fallback base URL) if redirect is active.
     */
    public static String rewriteBaseUrl(String originalBaseUrl, boolean isFallback) {
        return rewriteBaseUrl(originalBaseUrl, isFallback, CpmRedirectConfig.getEffective());
    }

    public static String rewriteBaseUrl(
            String originalBaseUrl,
            boolean isFallback,
            CpmRedirectConfig.ConfigData config
    ) {
        if (originalBaseUrl == null || config == null || !config.redirectActive) {
            return originalBaseUrl;
        }
        String normalized = CpmRedirectConfig.normalizeBaseUrl(originalBaseUrl, "");
        for (String match : config.matchUrls) {
            if (normalized.equalsIgnoreCase(match)) {
                String target = isFallback ? config.fallbackUrl : config.redirectUrl;
                if (config.debugLogging) {
                    CpmRedirectConfig.log("[CPM-Custom-Backend] Base URL: " + originalBaseUrl + " -> " + target);
                }
                return target;
            }
        }
        return originalBaseUrl;
    }

    /**
     * Rewrites a full request URL (e.g. https://paste.tom5454.com/raw/abc123?foo=1)
     * preserving the exact path and query string onto the configured redirectUrl.
     */
    public static URL rewriteUrl(URL originalUrl) {
        return rewriteUrl(originalUrl, CpmRedirectConfig.getEffective());
    }

    public static URL rewriteUrl(URL originalUrl, CpmRedirectConfig.ConfigData config) {
        if (originalUrl == null || config == null || !config.redirectActive) {
            return originalUrl;
        }

        String raw = originalUrl.toExternalForm();
        String lowerRaw = raw.toLowerCase();

        for (String match : config.matchUrls) {
            String lowerMatch = match.toLowerCase();
            if (lowerRaw.equals(lowerMatch)
                    || lowerRaw.startsWith(lowerMatch + "/")
                    || lowerRaw.startsWith(lowerMatch + "?")) {
                String suffix = raw.substring(match.length());
                String rewritten = config.redirectUrl + suffix;
                try {
                    URL target = URI.create(rewritten).toURL();
                    if (config.debugLogging) {
                        CpmRedirectConfig.log("[CPM-Custom-Backend] Request URL: " + raw + " -> " + rewritten);
                    }
                    return target;
                } catch (IllegalArgumentException | MalformedURLException e) {
                    CpmRedirectConfig.log("[CPM-Custom-Backend] Invalid redirectUrl \""
                            + config.redirectUrl + "\": " + e.getMessage());
                    return originalUrl;
                }
            }
        }

        return originalUrl;
    }
}
