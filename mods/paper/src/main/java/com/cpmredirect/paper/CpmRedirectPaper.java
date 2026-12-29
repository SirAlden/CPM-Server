package com.cpmredirect.paper;

import com.cpmredirect.common.CpmRedirectConfig;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.command.PluginCommand;
import org.bukkit.command.TabCompleter;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.plugin.RegisteredServiceProvider;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.scheduler.BukkitTask;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;

/**
 * Paper / Spigot / Purpur companion plugin for CPM Custom Backend.
 *
 * Defaults to https://paste.tom5454.com until redirectUrl is changed in plugins/CPMCustomBackend/config.yml.
 * Integrates with CustomPlayerModels-Bukkit via CPMPluginRegistry & ICommonAPI using reflection so it
 * stays resilient across CPM versions.
 */
public class CpmRedirectPaper extends JavaPlugin implements CommandExecutor, TabCompleter, Listener {
    private static final String ENFORCE_CHANNEL_ID = "cpm_custom_backend_enforce";

    private volatile Object cpmCommonApi = null;
    private volatile Object cpmMessageSender = null;
    private String redirectUrl = CpmRedirectConfig.DEFAULT_PRIMARY_URL;
    private String fallbackUrl = CpmRedirectConfig.DEFAULT_FALLBACK_URL;
    private List<String> matchUrls = Arrays.asList(
            CpmRedirectConfig.DEFAULT_PRIMARY_URL,
            CpmRedirectConfig.DEFAULT_FALLBACK_URL
    );
    private boolean enforceServerRedirect = false;
    private boolean requireClientMod = false;
    private boolean onlyEnforceCpmClients = true;
    private int enforcementTimeoutSeconds = 10;
    private String kickMessage = CpmRedirectConfig.DEFAULT_KICK_MESSAGE;
    private boolean upstreamFallback = true;
    private List<String> upstreamUrls = Arrays.asList(
            CpmRedirectConfig.DEFAULT_PRIMARY_URL,
            CpmRedirectConfig.DEFAULT_FALLBACK_URL
    );
    private String adminToken = "";
    private int timeoutMs = 10_000;
    private boolean defaultForced = true;
    private boolean defaultPersistent = false;
    private boolean debugLogging = false;

    private final Map<UUID, Boolean> verifiedClients = new ConcurrentHashMap<>();
    private final Map<UUID, Boolean> cpmDetectedClients = new ConcurrentHashMap<>();
    private final Map<UUID, BukkitTask> pendingKickTasks = new ConcurrentHashMap<>();

    @Override
    public void onEnable() {
        saveDefaultConfig();
        loadPluginConfig();
        getServer().getPluginManager().registerEvents(this, this);

        PluginCommand cmd = getCommand("cpmbackend");
        if (cmd != null) {
            cmd.setExecutor(this);
            cmd.setTabCompleter(this);
        }

        // Register with CPM slightly after startup or immediately if already loaded
        if (!hookCpmApi()) {
            Bukkit.getScheduler().runTaskLater(this, this::hookCpmApi, 20L);
        }

        getLogger().info("CPM Custom Backend enabled. Active base URL: " + redirectUrl
                + " | Server enforcement: " + (enforceServerRedirect ? "ON (requireClientMod=" + requireClientMod + ")" : "OFF"));
    }

    @Override
    public void onDisable() {
        for (BukkitTask task : pendingKickTasks.values()) {
            if (task != null) task.cancel();
        }
        pendingKickTasks.clear();
        verifiedClients.clear();
        cpmDetectedClients.clear();
    }

    private void loadPluginConfig() {
        reloadConfig();
        String rawRedirect = getConfig().getString("redirectUrl", CpmRedirectConfig.DEFAULT_PRIMARY_URL);
        String rawFallback = getConfig().getString("fallbackUrl", CpmRedirectConfig.DEFAULT_FALLBACK_URL);

        this.redirectUrl = CpmRedirectConfig.normalizeBaseUrl(rawRedirect, CpmRedirectConfig.DEFAULT_PRIMARY_URL);
        String normalizedFallback = CpmRedirectConfig.normalizeBaseUrl(
                rawFallback,
                CpmRedirectConfig.DEFAULT_FALLBACK_URL
        );

        boolean customActive = !this.redirectUrl.equalsIgnoreCase(CpmRedirectConfig.DEFAULT_PRIMARY_URL);
        if (customActive && normalizedFallback.equalsIgnoreCase(CpmRedirectConfig.DEFAULT_FALLBACK_URL)) {
            this.fallbackUrl = this.redirectUrl;
        } else {
            this.fallbackUrl = normalizedFallback;
        }

        List<String> configuredMatch = getConfig().getStringList("matchUrls");
        if (configuredMatch != null && !configuredMatch.isEmpty()) {
            List<String> cleaned = new ArrayList<>();
            for (String u : configuredMatch) {
                String norm = CpmRedirectConfig.normalizeBaseUrl(u, "");
                if (!norm.isEmpty()) cleaned.add(norm);
            }
            this.matchUrls = cleaned.isEmpty()
                    ? Arrays.asList(CpmRedirectConfig.DEFAULT_PRIMARY_URL, CpmRedirectConfig.DEFAULT_FALLBACK_URL)
                    : cleaned;
        } else {
            this.matchUrls = Arrays.asList(
                    CpmRedirectConfig.DEFAULT_PRIMARY_URL,
                    CpmRedirectConfig.DEFAULT_FALLBACK_URL
            );
        }

        this.enforceServerRedirect = getConfig().getBoolean("enforceServerRedirect", false);
        this.requireClientMod = getConfig().getBoolean("requireClientMod", false);
        this.onlyEnforceCpmClients = getConfig().getBoolean("onlyEnforceCpmClients", true);
        this.enforcementTimeoutSeconds = Math.max(3, getConfig().getInt("enforcementTimeoutSeconds", 10));
        String configuredKick = getConfig().getString("kickMessage", CpmRedirectConfig.DEFAULT_KICK_MESSAGE);
        this.kickMessage = (configuredKick == null || configuredKick.trim().isEmpty())
                ? CpmRedirectConfig.DEFAULT_KICK_MESSAGE
                : configuredKick.trim();

        this.upstreamFallback = getConfig().getBoolean("upstreamFallback", true);
        List<String> configuredUpstreams = getConfig().getStringList("upstreamUrls");
        if (configuredUpstreams != null && !configuredUpstreams.isEmpty()) {
            List<String> cleaned = new ArrayList<>();
            for (String u : configuredUpstreams) {
                String norm = CpmRedirectConfig.normalizeBaseUrl(u, "");
                if (!norm.isEmpty()) cleaned.add(norm);
            }
            this.upstreamUrls = cleaned.isEmpty()
                    ? Arrays.asList(CpmRedirectConfig.DEFAULT_PRIMARY_URL, CpmRedirectConfig.DEFAULT_FALLBACK_URL)
                    : cleaned;
        } else {
            this.upstreamUrls = Arrays.asList(
                    CpmRedirectConfig.DEFAULT_PRIMARY_URL,
                    CpmRedirectConfig.DEFAULT_FALLBACK_URL
            );
        }
        this.adminToken = getConfig().getString("adminToken", "").trim();

        this.timeoutMs = Math.max(1_000, getConfig().getInt("timeoutMs", 10_000));
        this.defaultForced = getConfig().getBoolean("defaultForced", true);
        this.defaultPersistent = getConfig().getBoolean("defaultPersistent", false);
        this.debugLogging = getConfig().getBoolean("debugLogging", false);
    }

    @SuppressWarnings({"unchecked", "rawtypes"})
    private boolean hookCpmApi() {
        if (this.cpmCommonApi != null) return true;

        try {
            Class<?> registryClass = Class.forName("com.tom.cpm.bukkit.CPMPluginRegistry");
            Class<?> pluginIface = Class.forName("com.tom.cpm.api.ICPMPlugin");

            RegisteredServiceProvider<?> rsp = getServer().getServicesManager().getRegistration((Class) registryClass);
            if (rsp == null || rsp.getProvider() == null) {
                getLogger().warning("CustomPlayerModels Bukkit service not registered yet.");
                return false;
            }

            Object pluginProxy = Proxy.newProxyInstance(
                    pluginIface.getClassLoader(),
                    new Class<?>[]{pluginIface},
                    (proxy, method, args) -> {
                        String name = method.getName();
                        if ("initCommon".equals(name) && args != null && args.length == 1) {
                            this.cpmCommonApi = args[0];
                            getLogger().info("Successfully hooked into Customizable Player Models ICommonAPI.");
                            registerEnforcementChannel(args[0]);
                            return null;
                        }
                        if ("getOwnerModId".equals(name)) {
                            return "cpm_custom_backend";
                        }
                        return null;
                    }
            );

            Method registerMethod = registryClass.getMethod("register", pluginIface);
            registerMethod.invoke(rsp.getProvider(), pluginProxy);
            return true;
        } catch (ClassNotFoundException e) {
            getLogger().warning(
                    "CustomPlayerModels Bukkit plugin not found. Install CustomPlayerModels-Bukkit to apply models."
            );
            return false;
        } catch (Exception e) {
            getLogger().warning("Failed to hook CPMPluginRegistry: " + e.getMessage());
            return false;
        }
    }

    private void registerEnforcementChannel(Object commonApi) {
        if (commonApi == null || cpmMessageSender != null) return;
        try {
            BiConsumer<Player, Object> handler = this::handleClientEnforcementMessage;
            Method reg = commonApi.getClass().getMethod(
                    "registerPluginMessage",
                    Class.class,
                    String.class,
                    BiConsumer.class
            );
            this.cpmMessageSender = reg.invoke(commonApi, Player.class, ENFORCE_CHANNEL_ID, handler);
            getLogger().info("Registered CPM server paste enforcement channel: " + ENFORCE_CHANNEL_ID);
        } catch (Exception e) {
            getLogger().warning("Could not register CPM enforcement channel (requires CPM 0.6.1+): " + e.getMessage());
        }
    }

    @EventHandler
    public void onPlayerJoin(PlayerJoinEvent event) {
        if (!enforceServerRedirect) return;
        Player player = event.getPlayer();
        UUID uuid = player.getUniqueId();
        verifiedClients.remove(uuid);
        cpmDetectedClients.remove(uuid);
        cancelPendingKick(uuid);

        Bukkit.getScheduler().runTaskLater(this, () -> {
            if (player.isOnline() && enforceServerRedirect) {
                if (sendEnforcePacket(player) || hasCpmChannels(player)) {
                    cpmDetectedClients.put(uuid, Boolean.TRUE);
                }
            }
        }, 20L);

        Bukkit.getScheduler().runTaskLater(this, () -> {
            if (player.isOnline() && enforceServerRedirect && !Boolean.TRUE.equals(verifiedClients.get(uuid))) {
                if (sendEnforcePacket(player) || hasCpmChannels(player)) {
                    cpmDetectedClients.put(uuid, Boolean.TRUE);
                }
            }
        }, 60L);

        if (requireClientMod) {
            BukkitTask kickTask = Bukkit.getScheduler().runTaskLater(this, () -> {
                pendingKickTasks.remove(uuid);
                if (player.isOnline() && enforceServerRedirect && requireClientMod
                        && !Boolean.TRUE.equals(verifiedClients.get(uuid))) {
                    boolean clientHasCpm = Boolean.TRUE.equals(cpmDetectedClients.get(uuid)) || hasCpmChannels(player);
                    if (onlyEnforceCpmClients && !clientHasCpm) {
                        if (debugLogging) {
                            getLogger().info("Allowing " + player.getName()
                                    + " (no CPM client detected; onlyEnforceCpmClients=true).");
                        }
                        return;
                    }
                    getLogger().info("Kicking " + player.getName()
                            + " (did not acknowledge enforced CPM paste server within "
                            + enforcementTimeoutSeconds + "s).");
                    player.kickPlayer(kickMessage);
                }
            }, enforcementTimeoutSeconds * 20L);
            pendingKickTasks.put(uuid, kickTask);
        }
    }

    @EventHandler
    public void onPlayerQuit(PlayerQuitEvent event) {
        UUID uuid = event.getPlayer().getUniqueId();
        cancelPendingKick(uuid);
        verifiedClients.remove(uuid);
        cpmDetectedClients.remove(uuid);
    }

    private static boolean hasCpmChannels(Player player) {
        if (player == null) return false;
        try {
            for (String channel : player.getListeningPluginChannels()) {
                if (channel != null && channel.toLowerCase().startsWith("cpm:")) {
                    return true;
                }
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private void cancelPendingKick(UUID uuid) {
        BukkitTask existing = pendingKickTasks.remove(uuid);
        if (existing != null) existing.cancel();
    }

    private void handleClientEnforcementMessage(Player player, Object nbtTag) {
        if (player == null || nbtTag == null) return;
        String type = nbtGetString(nbtTag, "type");
        UUID uuid = player.getUniqueId();

        if ("hello".equalsIgnoreCase(type)) {
            cpmDetectedClients.put(uuid, Boolean.TRUE);
            if (enforceServerRedirect) {
                sendEnforcePacket(player);
            } else {
                sendClearPacket(player);
            }
            return;
        }

        if ("ack".equalsIgnoreCase(type)) {
            cpmDetectedClients.put(uuid, Boolean.TRUE);
            boolean accepted = nbtGetBoolean(nbtTag, "accepted");
            cancelPendingKick(uuid);
            verifiedClients.put(uuid, accepted);
            if (accepted) {
                if (debugLogging) {
                    getLogger().info("Player " + player.getName() + " acknowledged enforced CPM paste server.");
                }
            } else {
                getLogger().info("Player " + player.getName()
                        + " declined enforced CPM paste server; CPM is force-disabled on their client (regular Minecraft skins only).");
                if (cpmCommonApi != null) {
                    Bukkit.getScheduler().runTask(this, () -> {
                        if (!player.isOnline()) return;
                        try {
                            Method resetMethod = cpmCommonApi.getClass().getMethod("resetPlayerModel", Class.class, Object.class);
                            resetMethod.invoke(cpmCommonApi, Player.class, player);
                        } catch (Exception ignored) {
                        }
                    });
                }
                if (enforceServerRedirect && requireClientMod) {
                    Bukkit.getScheduler().runTask(this, () -> {
                        if (player.isOnline()) {
                            player.kickPlayer(kickMessage);
                        }
                    });
                }
            }
        }
    }

    private boolean sendEnforcePacket(Player player) {
        if (cpmMessageSender == null || player == null) return false;
        Object tag = createNbtTag();
        if (tag == null) return false;
        nbtSetString(tag, "type", "enforce");
        nbtSetString(tag, "redirectUrl", redirectUrl);
        nbtSetString(tag, "fallbackUrl", fallbackUrl);
        nbtSetString(tag, "matchUrls", String.join(",", matchUrls));
        nbtSetBoolean(tag, "required", requireClientMod);
        return invokeSendMessageTo(player, tag);
    }

    private boolean sendClearPacket(Player player) {
        if (cpmMessageSender == null || player == null) return false;
        Object tag = createNbtTag();
        if (tag == null) return false;
        nbtSetString(tag, "type", "clear");
        return invokeSendMessageTo(player, tag);
    }

    private boolean invokeSendMessageTo(Player player, Object nbtTag) {
        try {
            for (Method m : cpmMessageSender.getClass().getMethods()) {
                if ("sendMessageTo".equals(m.getName()) && m.getParameterCount() == 2) {
                    Object res = m.invoke(cpmMessageSender, player, nbtTag);
                    return !(res instanceof Boolean) || (Boolean) res;
                }
            }
        } catch (Exception e) {
            if (debugLogging) {
                getLogger().warning("Failed sending CPM enforcement packet to " + player.getName() + ": " + e.getMessage());
            }
        }
        return false;
    }

    private static Object createNbtTag() {
        try {
            return Class.forName("com.tom.cpl.nbt.NBTTagCompound").getDeclaredConstructor().newInstance();
        } catch (Exception e) {
            return null;
        }
    }

    private static void nbtSetString(Object tag, String key, String value) {
        if (value == null) return;
        try {
            tag.getClass().getMethod("setString", String.class, String.class).invoke(tag, key, value);
        } catch (Exception ignored) {
        }
    }

    private static String nbtGetString(Object tag, String key) {
        try {
            Object res = tag.getClass().getMethod("getString", String.class).invoke(tag, key);
            return res != null ? String.valueOf(res) : "";
        } catch (Exception e) {
            return "";
        }
    }

    private static void nbtSetBoolean(Object tag, String key, boolean value) {
        try {
            tag.getClass().getMethod("setBoolean", String.class, boolean.class).invoke(tag, key, value);
        } catch (Exception ignored) {
        }
    }

    private static boolean nbtGetBoolean(Object tag, String key) {
        try {
            Object res = tag.getClass().getMethod("getBoolean", String.class).invoke(tag, key);
            return res instanceof Boolean && (Boolean) res;
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (!sender.hasPermission("cpmcustombackend.admin")) {
            sender.sendMessage(ChatColor.RED + "You do not have permission to use /cpmbackend.");
            return true;
        }

        if (args.length == 0 || "status".equalsIgnoreCase(args[0])) {
            long verifiedCount = verifiedClients.values().stream().filter(Boolean.TRUE::equals).count();
            sender.sendMessage(ChatColor.AQUA + "[CPM Custom Backend] " + ChatColor.WHITE + "Redirect URL: "
                    + ChatColor.GREEN + redirectUrl);
            sender.sendMessage(ChatColor.AQUA + "[CPM Custom Backend] " + ChatColor.WHITE + "Fallback URL: "
                    + ChatColor.GRAY + fallbackUrl);
            sender.sendMessage(ChatColor.AQUA + "[CPM Custom Backend] " + ChatColor.WHITE + "Server Enforcement: "
                    + (enforceServerRedirect
                    ? ChatColor.GREEN + "Enabled" + ChatColor.GRAY + " (requireClientMod=" + requireClientMod
                    + ", onlyEnforceCpmClients=" + onlyEnforceCpmClients + ", verified=" + verifiedCount + ")"
                    : ChatColor.GRAY + "Disabled"));
            sender.sendMessage(ChatColor.AQUA + "[CPM Custom Backend] " + ChatColor.WHITE + "Upstream Fallback: "
                    + (upstreamFallback ? ChatColor.GREEN + "Enabled" : ChatColor.GRAY + "Disabled"));
            sender.sendMessage(ChatColor.AQUA + "[CPM Custom Backend] " + ChatColor.WHITE + "CPM API Hooked: "
                    + (cpmCommonApi != null ? ChatColor.GREEN + "Yes" : ChatColor.RED + "No"));
            return true;
        }

        if ("reload".equalsIgnoreCase(args[0])) {
            loadPluginConfig();
            hookCpmApi();
            if (cpmMessageSender != null) {
                for (Player p : Bukkit.getOnlinePlayers()) {
                    if (enforceServerRedirect) {
                        sendEnforcePacket(p);
                    } else {
                        sendClearPacket(p);
                    }
                }
            }
            sender.sendMessage(ChatColor.GREEN + "[CPM Custom Backend] Configuration reloaded. URL: " + redirectUrl
                    + " | Enforcement: " + (enforceServerRedirect ? "ON" : "OFF"));
            return true;
        }

        if ("reset".equalsIgnoreCase(args[0])) {
            if (args.length < 2) {
                sender.sendMessage(ChatColor.YELLOW + "Usage: /cpmbackend reset <player>");
                return true;
            }
            Player target = Bukkit.getPlayerExact(args[1]);
            if (target == null) {
                sender.sendMessage(ChatColor.RED + "Player not found: " + args[1]);
                return true;
            }
            if (cpmCommonApi == null && !hookCpmApi()) {
                sender.sendMessage(ChatColor.RED + "CPM ICommonAPI is not available.");
                return true;
            }
            try {
                Method resetMethod = cpmCommonApi.getClass().getMethod("resetPlayerModel", Class.class, Object.class);
                resetMethod.invoke(cpmCommonApi, Player.class, target);
                sender.sendMessage(ChatColor.GREEN + "[CPM Custom Backend] Reset CPM model for " + target.getName() + ".");
            } catch (Exception e) {
                sender.sendMessage(ChatColor.RED + "[CPM Custom Backend] Failed to reset model: " + e.getMessage());
            }
            return true;
        }

        if ("apply".equalsIgnoreCase(args[0])) {
            if (args.length < 3) {
                sender.sendMessage(ChatColor.YELLOW + "Usage: /cpmbackend apply <player> <pasteId|static/path> [forced]");
                return true;
            }
            Player target = Bukkit.getPlayerExact(args[1]);
            if (target == null) {
                sender.sendMessage(ChatColor.RED + "Player not found: " + args[1]);
                return true;
            }
            if (cpmCommonApi == null && !hookCpmApi()) {
                sender.sendMessage(ChatColor.RED + "CPM ICommonAPI is not available.");
                return true;
            }

            String targetPath = args[2];
            boolean forced = args.length >= 4 ? Boolean.parseBoolean(args[3]) : defaultForced;
            String ownerUuid = target.getUniqueId().toString().replace("-", "");
            String ownerName = target.getName();

            sender.sendMessage(ChatColor.GRAY + "[CPM Custom Backend] Fetching raw CPM data for " + target.getName() + "...");
            Bukkit.getScheduler().runTaskAsynchronously(this, () -> {
                try {
                    byte[] rawBytes = fetchRawWithFallback(targetPath, ownerUuid, ownerName);
                    Bukkit.getScheduler().runTask(this, () -> {
                        if (!target.isOnline()) return;
                        try {
                            applyModelBytes(target, rawBytes, forced);
                            sender.sendMessage(ChatColor.GREEN + "[CPM Custom Backend] Applied \"" + targetPath
                                    + "\" to " + target.getName() + " (" + rawBytes.length + " bytes).");
                        } catch (Exception ex) {
                            sender.sendMessage(ChatColor.RED + "[CPM Custom Backend] Failed to apply model: " + ex.getMessage());
                        }
                    });
                } catch (IOException ex) {
                    Bukkit.getScheduler().runTask(this, () ->
                            sender.sendMessage(ChatColor.RED + "[CPM Custom Backend] Download failed: " + ex.getMessage())
                    );
                }
            });
            return true;
        }

        sender.sendMessage(ChatColor.YELLOW + "Usage: /cpmbackend <status|reload|apply|reset>");
        return true;
    }

    private String buildEndpointUrl(String base, String targetPath) {
        if (targetPath.startsWith("http://") || targetPath.startsWith("https://")) {
            return targetPath;
        }
        if (targetPath.startsWith("/")) {
            return base + targetPath;
        }
        if (targetPath.startsWith("static/") || targetPath.startsWith("raw/")) {
            return base + "/" + targetPath;
        }
        return base + "/raw/" + targetPath;
    }

    private byte[] fetchRawWithFallback(String targetPath, String ownerUuid, String ownerName) throws IOException {
        String primary = buildEndpointUrl(redirectUrl, targetPath);
        try {
            return httpGetBytes(primary, !adminToken.isEmpty() ? ownerUuid : null, !adminToken.isEmpty() ? ownerName : null);
        } catch (IOException primaryErr) {
            if (!fallbackUrl.equalsIgnoreCase(redirectUrl)
                    && !targetPath.startsWith("http://")
                    && !targetPath.startsWith("https://")) {
                String secondary = buildEndpointUrl(fallbackUrl, targetPath);
                if (debugLogging) {
                    getLogger().info("Primary fetch failed (" + primaryErr.getMessage() + "), trying fallback: " + secondary);
                }
                try {
                    return httpGetBytes(secondary, null, null);
                } catch (IOException ignored) {
                    // Continue to official upstream fallback below
                }
            }

            if (upstreamFallback && !targetPath.startsWith("http://") && !targetPath.startsWith("https://")) {
                String pasteId = extractPasteId(targetPath);
                for (String upstreamBase : upstreamUrls) {
                    if (upstreamBase.equalsIgnoreCase(redirectUrl) || upstreamBase.equalsIgnoreCase(fallbackUrl)) {
                        continue;
                    }
                    String upstreamUrl = upstreamBase + "/raw/" + pasteId;
                    try {
                        if (debugLogging) {
                            getLogger().info("Pulling missing model from official upstream: " + upstreamUrl);
                        }
                        byte[] data = httpGetBytes(upstreamUrl, null, null);
                        if (!adminToken.isEmpty() && !redirectUrl.equalsIgnoreCase(CpmRedirectConfig.DEFAULT_PRIMARY_URL)) {
                            uploadToCustomServer(pasteId, data, ownerUuid, ownerName);
                        }
                        return data;
                    } catch (IOException ignored) {
                        // Try next upstream URL
                    }
                }
            }

            throw primaryErr;
        }
    }

    private static String extractPasteId(String targetPath) {
        String cleaned = targetPath.trim();
        if (cleaned.startsWith("/raw/")) return cleaned.substring(5);
        if (cleaned.startsWith("raw/")) return cleaned.substring(4);
        if (cleaned.startsWith("/")) return cleaned.substring(1);
        return cleaned;
    }

    private void uploadToCustomServer(String pasteId, byte[] data, String ownerUuid, String ownerName) {
        HttpURLConnection conn = null;
        try {
            String encodedId = URLEncoder.encode(pasteId, StandardCharsets.UTF_8);
            StringBuilder urlBuf = new StringBuilder(redirectUrl)
                    .append("/api/admin/pastes?id=").append(encodedId)
                    .append("&name=").append(encodedId);
            if (ownerName != null && !ownerName.isEmpty()) {
                urlBuf.append("&owner=").append(URLEncoder.encode(ownerName, StandardCharsets.UTF_8));
            }
            if (ownerUuid != null && !ownerUuid.isEmpty()) {
                urlBuf.append("&ownerUuid=").append(URLEncoder.encode(ownerUuid, StandardCharsets.UTF_8));
            }
            conn = (HttpURLConnection) URI.create(urlBuf.toString()).toURL().openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setRequestProperty("X-Admin-Token", adminToken);
            conn.setRequestProperty("File-Name", pasteId);
            if (ownerUuid != null && !ownerUuid.isEmpty()) {
                conn.setRequestProperty("X-CPM-Owner-UUID", ownerUuid);
            }
            if (ownerName != null && !ownerName.isEmpty()) {
                conn.setRequestProperty("X-CPM-Owner-Name", ownerName);
            }
            conn.setRequestProperty("Content-Length", String.valueOf(data.length));
            try (OutputStream out = conn.getOutputStream()) {
                out.write(data);
            }
            int code = conn.getResponseCode();
            if (code >= 200 && code < 300) {
                getLogger().info("Auto-uploaded official CPM model \"" + pasteId + "\" (owner=" + ownerName + "/" + ownerUuid + ") to " + redirectUrl);
            } else if (debugLogging) {
                getLogger().warning("Auto-upload of \"" + pasteId + "\" returned HTTP " + code);
            }
        } catch (Exception e) {
            getLogger().warning("Failed to auto-upload \"" + pasteId + "\" to " + redirectUrl + ": " + e.getMessage());
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private byte[] httpGetBytes(String urlStr, String ownerUuid, String ownerName) throws IOException {
        if (debugLogging) {
            getLogger().info("Fetching raw CPM data from: " + urlStr);
        }
        URL url = URI.create(urlStr).toURL();
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(timeoutMs);
        conn.setReadTimeout(timeoutMs);
        conn.setRequestProperty("User-Agent", "CPMCustomBackend-Paper/1.0");
        if (!adminToken.isEmpty() && ownerUuid != null && !ownerUuid.isEmpty()) {
            conn.setRequestProperty("X-Admin-Token", adminToken);
            conn.setRequestProperty("X-CPM-Owner-UUID", ownerUuid);
            if (ownerName != null && !ownerName.isEmpty()) {
                conn.setRequestProperty("X-CPM-Owner-Name", ownerName);
            }
        }

        int status = conn.getResponseCode();
        if (status < 200 || status >= 300) {
            throw new IOException("HTTP " + status + " from " + urlStr);
        }

        try (InputStream in = conn.getInputStream();
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int read;
            while ((read = in.read(buf)) != -1) {
                out.write(buf, 0, read);
            }
            return out.toByteArray();
        } finally {
            conn.disconnect();
        }
    }

    private void applyModelBytes(Player player, byte[] rawBytes, boolean forced) throws Exception {
        Class<?> apiClass = cpmCommonApi.getClass();

        // First try binary ModelFile.load(InputStream) -> setPlayerModel(Class, Object, ModelFile, boolean)
        try {
            Class<?> modelFileClass = Class.forName("com.tom.cpm.shared.io.ModelFile");
            Method loadMethod = modelFileClass.getMethod("load", InputStream.class);
            Object modelFile = loadMethod.invoke(null, new ByteArrayInputStream(rawBytes));
            Method setModel = apiClass.getMethod(
                    "setPlayerModel", Class.class, Object.class, modelFileClass, boolean.class
            );
            setModel.invoke(cpmCommonApi, Player.class, player, modelFile, forced);
            return;
        } catch (Exception ignored) {
            // Fall through to raw Base64 text model overload
        }

        String textData = new String(rawBytes, StandardCharsets.UTF_8).trim();
        try {
            Method setBase64 = apiClass.getMethod(
                    "setPlayerModel", Class.class, Object.class, String.class, boolean.class, boolean.class
            );
            setBase64.invoke(cpmCommonApi, Player.class, player, textData, forced, defaultPersistent);
        } catch (NoSuchMethodException e) {
            Method setBase64Short = apiClass.getMethod(
                    "setPlayerModel", Class.class, Object.class, String.class, boolean.class
            );
            setBase64Short.invoke(cpmCommonApi, Player.class, player, textData, forced);
        }
    }

    @Override
    public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
        if (!sender.hasPermission("cpmcustombackend.admin")) {
            return Collections.emptyList();
        }
        if (args.length == 1) {
            return filterPrefix(Arrays.asList("status", "reload", "apply", "reset"), args[0]);
        }
        if (args.length == 2 && ("apply".equalsIgnoreCase(args[0]) || "reset".equalsIgnoreCase(args[0]))) {
            List<String> names = new ArrayList<>();
            for (Player p : Bukkit.getOnlinePlayers()) {
                names.add(p.getName());
            }
            return filterPrefix(names, args[1]);
        }
        if (args.length == 4 && "apply".equalsIgnoreCase(args[0])) {
            return filterPrefix(Arrays.asList("true", "false"), args[3]);
        }
        return Collections.emptyList();
    }

    private static List<String> filterPrefix(List<String> options, String prefix) {
        String lower = prefix.toLowerCase();
        List<String> out = new ArrayList<>();
        for (String opt : options) {
            if (opt.toLowerCase().startsWith(lower)) {
                out.add(opt);
            }
        }
        return out;
    }
}
