package com.cpmredirect.common;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;

import static org.junit.jupiter.api.Assertions.*;

class UrlRewriterTest {
    @Test
    void defaultsToOriginalUrlsUntilChanged(@TempDir Path tempDir) throws Exception {
        Path cfgFile = tempDir.resolve("cpm-custom-backend.properties");
        CpmRedirectConfig.setConfigPath(cfgFile);
        CpmRedirectConfig.ConfigData cfg = CpmRedirectConfig.get();

        assertTrue(Files.exists(cfgFile), "Default config file should be auto-created");
        assertEquals("https://paste.tom5454.com", cfg.redirectUrl);
        assertEquals("https://cf-paste.tom5454.com", cfg.fallbackUrl);
        assertFalse(cfg.redirectActive, "Redirect must be inactive while at stock default");

        URL rawUrl = new URL("https://paste.tom5454.com/raw/abc123");
        assertEquals(rawUrl, UrlRewriter.rewriteUrl(rawUrl, cfg));
        assertEquals("https://paste.tom5454.com", UrlRewriter.rewriteBaseUrl("https://paste.tom5454.com", false, cfg));
    }

    @Test
    void rewritesPrimaryFallbackAndRawPathsWhenConfigured(@TempDir Path tempDir) throws Exception {
        Path cfgFile = tempDir.resolve("cpm-custom-backend.properties");
        Files.writeString(
                cfgFile,
                "redirectUrl=https://cpm.myserver.net/\n"
                        + "fallbackUrl=https://cf-paste.tom5454.com\n"
                        + "matchUrls=https://paste.tom5454.com,https://cf-paste.tom5454.com\n",
                StandardCharsets.UTF_8
        );

        CpmRedirectConfig.setConfigPath(cfgFile);
        CpmRedirectConfig.ConfigData cfg = CpmRedirectConfig.reload();

        assertTrue(cfg.redirectActive);
        assertEquals("https://cpm.myserver.net", cfg.redirectUrl);
        // Stock Cloudflare fallback should follow custom redirectUrl automatically
        assertEquals("https://cpm.myserver.net", cfg.fallbackUrl);

        assertEquals(
                "https://cpm.myserver.net/raw/xyz789",
                UrlRewriter.rewriteUrl(new URL("https://paste.tom5454.com/raw/xyz789"), cfg).toExternalForm()
        );
        assertEquals(
                "https://cpm.myserver.net/api/connect?name=Steve",
                UrlRewriter.rewriteUrl(new URL("https://cf-paste.tom5454.com/api/connect?name=Steve"), cfg).toExternalForm()
        );
        // Unrelated URLs (e.g. Mojang session server or GitHub Gists) must not be touched
        URL mojang = new URL("https://sessionserver.mojang.com/session/minecraft/join");
        assertEquals(mojang, UrlRewriter.rewriteUrl(mojang, cfg));
    }

    @Test
    void respectsCustomFallbackUrlWhenExplicitlySet() {
        CpmRedirectConfig.ConfigData cfg = new CpmRedirectConfig.ConfigData(
                "https://cpm1.example.com",
                "https://cpm2.example.com/",
                Arrays.asList("https://paste.tom5454.com", "https://cf-paste.tom5454.com"),
                false
        );

        assertEquals("https://cpm1.example.com", UrlRewriter.rewriteBaseUrl("https://paste.tom5454.com", false, cfg));
        assertEquals("https://cpm2.example.com", UrlRewriter.rewriteBaseUrl("https://cf-paste.tom5454.com", true, cfg));
    }

    @Test
    void serverEnforcementOverridesLocalConfigAndRevertsOnDisconnect(@TempDir Path tempDir) throws Exception {
        ServerEnforcementState.clearOverride();
        Path cfgFile = tempDir.resolve("cpm-custom-backend.properties");
        CpmRedirectConfig.setConfigPath(cfgFile);
        CpmRedirectConfig.ConfigData local = CpmRedirectConfig.get();

        // Defaults: client allows server enforcement, server enforcement is off, onlyEnforceCpmClients is true
        assertTrue(local.allowServerEnforcement);
        assertFalse(local.enforceServerRedirect);
        assertFalse(local.requireClientMod);
        assertTrue(local.onlyEnforceCpmClients);

        // Apply server-enforced paste server override
        assertTrue(ServerEnforcementState.applyOverride(
                "https://cpm.enforced.net/",
                "https://cf-cpm.enforced.net/",
                Arrays.asList("https://paste.tom5454.com", "https://cf-paste.tom5454.com")
        ));

        // Effective config now uses server-enforced URLs even though local config is still default!
        assertEquals(
                "https://cpm.enforced.net/raw/abc123",
                UrlRewriter.rewriteUrl(new URL("https://paste.tom5454.com/raw/abc123")).toExternalForm()
        );
        assertEquals(
                "https://cf-cpm.enforced.net",
                UrlRewriter.rewriteBaseUrl("https://cf-paste.tom5454.com", true)
        );

        // Disconnect clears override and reverts immediately to stock default
        ServerEnforcementState.clearOverride();
        assertFalse(ServerEnforcementState.isOverrideActive());
        assertEquals(
                "https://paste.tom5454.com/raw/abc123",
                UrlRewriter.rewriteUrl(new URL("https://paste.tom5454.com/raw/abc123")).toExternalForm()
        );
    }

    @Test
    void clientRefusalForceDisablesCpmAndBlocksPasteRequestsUntilDisconnect(@TempDir Path tempDir) throws Exception {
        ServerEnforcementState.clearOverride();
        Path cfgFile = tempDir.resolve("cpm-custom-backend.properties");
        Files.writeString(
                cfgFile,
                "redirectUrl=https://paste.tom5454.com\nallowServerEnforcement=false\n",
                StandardCharsets.UTF_8
        );
        CpmRedirectConfig.setConfigPath(cfgFile);
        CpmRedirectConfig.reload();

        // Simulate server sending enforce while client has allowServerEnforcement=false
        ServerEnforcementState.forceDisableCpm("Server enforces https://cpm.enforced.net, allowServerEnforcement=false");
        assertTrue(ServerEnforcementState.isCpmForceDisabled());
        assertFalse(ServerEnforcementState.isOverrideActive());

        // Any paste HTTP request must now throw IOException
        assertThrows(java.io.IOException.class, UrlRewriter::ensureNotForceDisabled);

        // On disconnect, CPM is cleanly re-enabled and local config is restored
        ServerEnforcementState.clearOverride();
        assertFalse(ServerEnforcementState.isCpmForceDisabled());
        assertDoesNotThrow(UrlRewriter::ensureNotForceDisabled);
        assertEquals(
                "https://paste.tom5454.com/raw/abc123",
                UrlRewriter.rewriteUrl(new URL("https://paste.tom5454.com/raw/abc123")).toExternalForm()
        );
    }
}
