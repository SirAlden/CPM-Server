package com.cpmredirect.common;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Properties;

/**
 * Zero-dependency configuration loader for CPM Custom Backend.
 *
 * Writes a documented default config file at {@code config/cpm-custom-backend.properties}
 * pointing to the original CPM paste server URLs until changed by the user.
 */
public final class CpmRedirectConfig {
    public static final String DEFAULT_PRIMARY_URL = "https://paste.tom5454.com";
    public static final String DEFAULT_FALLBACK_URL = "https://cf-paste.tom5454.com";
    public static final String DEFAULT_MATCH_URLS = DEFAULT_PRIMARY_URL + "," + DEFAULT_FALLBACK_URL;
    public static final String DEFAULT_KICK_MESSAGE =
            "This server enforces a CPM Custom Backend server. Install CPM Custom Backend (https://brokensatellite.net) with allowServerEnforcement=true.";

    private static final long RELOAD_CHECK_INTERVAL_MS = 2_000L;

    private static volatile Path configPath = Paths.get("config", "cpm-custom-backend.properties");
    private static volatile ConfigData cached;
    private static volatile long lastCheckedMs = 0L;
    private static volatile long lastModifiedMs = -1L;

    private CpmRedirectConfig() {}

    public static final class ConfigData {
        public final String redirectUrl;
        public final String fallbackUrl;
        public final List<String> matchUrls;
        public final boolean debugLogging;
        public final boolean redirectActive;

        // Client & Server Enforcement Options
        public final boolean allowServerEnforcement;
        public final boolean enforceServerRedirect;
        public final boolean requireClientMod;
        public final boolean onlyEnforceCpmClients;
        public final int enforcementTimeoutSeconds;
        public final String kickMessage;

        public ConfigData(
                String redirectUrl,
                String fallbackUrl,
                List<String> matchUrls,
                boolean debugLogging
        ) {
            this(
                    redirectUrl,
                    fallbackUrl,
                    matchUrls,
                    debugLogging,
                    true,
                    false,
                    false,
                    true,
                    10,
                    DEFAULT_KICK_MESSAGE
            );
        }

        public ConfigData(
                String redirectUrl,
                String fallbackUrl,
                List<String> matchUrls,
                boolean debugLogging,
                boolean allowServerEnforcement,
                boolean enforceServerRedirect,
                boolean requireClientMod,
                int enforcementTimeoutSeconds,
                String kickMessage
        ) {
            this(
                    redirectUrl,
                    fallbackUrl,
                    matchUrls,
                    debugLogging,
                    allowServerEnforcement,
                    enforceServerRedirect,
                    requireClientMod,
                    true,
                    enforcementTimeoutSeconds,
                    kickMessage
            );
        }

        public ConfigData(
                String redirectUrl,
                String fallbackUrl,
                List<String> matchUrls,
                boolean debugLogging,
                boolean allowServerEnforcement,
                boolean enforceServerRedirect,
                boolean requireClientMod,
                boolean onlyEnforceCpmClients,
                int enforcementTimeoutSeconds,
                String kickMessage
        ) {
            this.redirectUrl = normalizeBaseUrl(redirectUrl, DEFAULT_PRIMARY_URL);
            this.redirectActive = !this.redirectUrl.equalsIgnoreCase(DEFAULT_PRIMARY_URL);

            String normalizedFallback = normalizeBaseUrl(fallbackUrl, DEFAULT_FALLBACK_URL);
            if (this.redirectActive && normalizedFallback.equalsIgnoreCase(DEFAULT_FALLBACK_URL)) {
                this.fallbackUrl = this.redirectUrl;
            } else {
                this.fallbackUrl = normalizedFallback;
            }

            List<String> cleaned = new ArrayList<>();
            if (matchUrls != null) {
                for (String entry : matchUrls) {
                    String norm = normalizeBaseUrl(entry, "");
                    if (!norm.isEmpty()) {
                        cleaned.add(norm);
                    }
                }
            }
            if (cleaned.isEmpty()) {
                cleaned.add(DEFAULT_PRIMARY_URL);
                cleaned.add(DEFAULT_FALLBACK_URL);
            }
            this.matchUrls = Collections.unmodifiableList(cleaned);
            this.debugLogging = debugLogging;
            this.allowServerEnforcement = allowServerEnforcement;
            this.enforceServerRedirect = enforceServerRedirect;
            this.requireClientMod = requireClientMod;
            this.onlyEnforceCpmClients = onlyEnforceCpmClients;
            this.enforcementTimeoutSeconds = Math.max(3, enforcementTimeoutSeconds);
            this.kickMessage = (kickMessage == null || kickMessage.trim().isEmpty())
                    ? DEFAULT_KICK_MESSAGE
                    : kickMessage.trim();
        }
    }

    public static void setConfigPath(Path path) {
        if (path != null) {
            configPath = path;
            cached = null;
            lastCheckedMs = 0L;
            lastModifiedMs = -1L;
        }
    }

    public static Path getConfigPath() {
        return configPath;
    }

    /**
     * Returns the local file configuration (without any active server-enforced override).
     */
    public static ConfigData get() {
        long now = System.currentTimeMillis();
        ConfigData current = cached;
        if (current != null && (now - lastCheckedMs) < RELOAD_CHECK_INTERVAL_MS) {
            return current;
        }

        synchronized (CpmRedirectConfig.class) {
            lastCheckedMs = now;
            Path path = configPath;
            try {
                if (!Files.exists(path)) {
                    writeDefaultConfig(path);
                }
                long mtime = Files.getLastModifiedTime(path).toMillis();
                if (cached != null && mtime == lastModifiedMs) {
                    return cached;
                }
                cached = readConfig(path);
                lastModifiedMs = mtime;
            } catch (IOException e) {
                log("[CPM-Custom-Backend] Failed to load config at " + path + ": " + e.getMessage());
                if (cached == null) {
                    cached = defaultData();
                }
            }
            return cached;
        }
    }

    /**
     * Returns the effective configuration for outbound CPM paste requests:
     * if connected to a Minecraft server that enforced a custom paste URL (and the client
     * has {@code allowServerEnforcement=true}), the server-enforced URLs take precedence.
     */
    public static ConfigData getEffective() {
        ConfigData local = get();
        if (local.allowServerEnforcement) {
            ConfigData enforced = ServerEnforcementState.getOverride(local);
            if (enforced != null) {
                return enforced;
            }
        }
        return local;
    }

    public static ConfigData reload() {
        synchronized (CpmRedirectConfig.class) {
            lastCheckedMs = 0L;
            lastModifiedMs = -1L;
            cached = null;
            return get();
        }
    }

    public static ConfigData defaultData() {
        return new ConfigData(
                DEFAULT_PRIMARY_URL,
                DEFAULT_FALLBACK_URL,
                parseList(DEFAULT_MATCH_URLS),
                false,
                true,
                false,
                false,
                true,
                10,
                DEFAULT_KICK_MESSAGE
        );
    }

    private static ConfigData readConfig(Path path) throws IOException {
        Properties props = new Properties();
        try (InputStream in = Files.newInputStream(path)) {
            props.load(in);
        }

        String redirectUrl = props.getProperty("redirectUrl", DEFAULT_PRIMARY_URL);
        String fallbackUrl = props.getProperty("fallbackUrl", DEFAULT_FALLBACK_URL);
        String matchUrlsRaw = props.getProperty("matchUrls", DEFAULT_MATCH_URLS);
        boolean debugLogging = Boolean.parseBoolean(props.getProperty("debugLogging", "false").trim());
        boolean allowServerEnforcement = Boolean.parseBoolean(
                props.getProperty("allowServerEnforcement", "true").trim()
        );
        boolean enforceServerRedirect = Boolean.parseBoolean(
                props.getProperty("enforceServerRedirect", "false").trim()
        );
        boolean requireClientMod = Boolean.parseBoolean(
                props.getProperty("requireClientMod", "false").trim()
        );
        boolean onlyEnforceCpmClients = Boolean.parseBoolean(
                props.getProperty("onlyEnforceCpmClients", "true").trim()
        );
        int timeoutSeconds = parseIntSafe(props.getProperty("enforcementTimeoutSeconds", "10"), 10);
        String kickMessage = props.getProperty("kickMessage", DEFAULT_KICK_MESSAGE);

        ConfigData data = new ConfigData(
                redirectUrl,
                fallbackUrl,
                parseList(matchUrlsRaw),
                debugLogging,
                allowServerEnforcement,
                enforceServerRedirect,
                requireClientMod,
                onlyEnforceCpmClients,
                timeoutSeconds,
                kickMessage
        );

        if (data.redirectActive) {
            log("[CPM-Custom-Backend] Active local redirect: " + data.redirectUrl
                    + " (fallback: " + data.fallbackUrl + ")");
        } else if (data.debugLogging) {
            log("[CPM-Custom-Backend] Using default CPM paste server (" + DEFAULT_PRIMARY_URL + ")");
        }

        if (data.enforceServerRedirect) {
            log("[CPM-Custom-Backend] Server paste enforcement ENABLED -> " + data.redirectUrl
                    + " (requireClientMod=" + data.requireClientMod
                    + ", onlyEnforceCpmClients=" + data.onlyEnforceCpmClients + ")");
        }

        return data;
    }

    private static void writeDefaultConfig(Path path) throws IOException {
        Path parent = path.getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }

        String content = ""
                + "# ====================================================================\n"
                + "# CPM Custom Backend Configuration (by BrokenSatellite - brokensatellite.net)\n"
                + "# Connects Customizable Player Models (CPM) paste & raw data requests\n"
                + "# to your CPM Custom Backend server.\n"
                + "# ====================================================================\n"
                + "\n"
                + "# Primary paste server base URL.\n"
                + "# Defaults to the original CPM paste server until you change it.\n"
                + "# Example custom server: https://cpm.yourdomain.com\n"
                + "redirectUrl=" + DEFAULT_PRIMARY_URL + "\n"
                + "\n"
                + "# Fallback paste server base URL (used if the primary fails).\n"
                + "# If you change redirectUrl and leave this at the default, redirectUrl\n"
                + "# is automatically used as the fallback as well.\n"
                + "fallbackUrl=" + DEFAULT_FALLBACK_URL + "\n"
                + "\n"
                + "# Comma-separated original base URLs to intercept and rewrite whenever\n"
                + "# redirectUrl is changed from the default.\n"
                + "matchUrls=" + DEFAULT_MATCH_URLS + "\n"
                + "\n"
                + "# --------------------------------------------------------------------\n"
                + "# Server Enforcement Options\n"
                + "# --------------------------------------------------------------------\n"
                + "\n"
                + "# [CLIENT] Allow Minecraft servers you join to enforce their custom paste\n"
                + "# server URL while you are connected (reverts automatically on disconnect).\n"
                + "allowServerEnforcement=true\n"
                + "\n"
                + "# [SERVER] Push this server's redirectUrl to all connecting players with\n"
                + "# CPM Custom Backend installed (requires CPM 0.6.1+ on both server and client).\n"
                + "enforceServerRedirect=false\n"
                + "\n"
                + "# [SERVER] Strict enforcement: if true (and enforceServerRedirect=true),\n"
                + "# disconnect players who do not acknowledge the enforced paste server.\n"
                + "requireClientMod=false\n"
                + "\n"
                + "# [SERVER] When true (default), requireClientMod only applies to players who\n"
                + "# actually have CPM installed—pure vanilla clients without CPM can join freely.\n"
                + "# Set to false to require CPM Custom Backend from every connecting player.\n"
                + "onlyEnforceCpmClients=true\n"
                + "\n"
                + "# [SERVER] Grace period in seconds to wait for client ACK before kicking.\n"
                + "enforcementTimeoutSeconds=10\n"
                + "\n"
                + "# [SERVER] Kick message shown when requireClientMod=true and ACK fails.\n"
                + "kickMessage=" + DEFAULT_KICK_MESSAGE + "\n"
                + "\n"
                + "# Log redirected URLs and enforcement handshakes (true or false).\n"
                + "debugLogging=false\n";

        try (OutputStream out = Files.newOutputStream(path)) {
            out.write(content.getBytes(StandardCharsets.UTF_8));
        }
    }

    public static String normalizeBaseUrl(String raw, String fallback) {
        if (raw == null) return fallback;
        String trimmed = raw.trim();
        while (trimmed.endsWith("/")) {
            trimmed = trimmed.substring(0, trimmed.length() - 1);
        }
        return trimmed.isEmpty() ? fallback : trimmed;
    }

    public static List<String> parseList(String raw) {
        List<String> list = new ArrayList<>();
        if (raw == null || raw.trim().isEmpty()) return list;
        for (String part : raw.split(",")) {
            String trimmed = part.trim();
            if (!trimmed.isEmpty()) {
                list.add(trimmed);
            }
        }
        return list;
    }

    private static int parseIntSafe(String raw, int fallback) {
        if (raw == null) return fallback;
        try {
            return Integer.parseInt(raw.trim());
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    public static void log(String message) {
        System.out.println(message);
    }
}
