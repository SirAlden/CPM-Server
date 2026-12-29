package com.cpmredirect.common.cpm;

import com.cpmredirect.common.CpmRedirectConfig;
import com.cpmredirect.common.ServerEnforcementState;

import java.lang.reflect.Method;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.BiConsumer;

/**
 * Cross-loader, cross-version server paste enforcement bridge built on top of
 * CPM's official platform-independent plugin messaging API (0.6.1+).
 *
 * Works identically on Fabric, Quilt, Forge, NeoForge, and Paper/Spigot across MC 1.18.1 - 26.x+.
 */
public final class CpmPluginBridge {
    public static final String CHANNEL_ID = "cpm_custom_backend_enforce";

    private static final ScheduledExecutorService SCHEDULER = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "cpm-custom-backend-enforcement");
        t.setDaemon(true);
        return t;
    });

    private static volatile Object clientMessageSender = null;
    private static volatile Object serverMessageSender = null;
    private static volatile Object serverCommonApi = null;
    private static volatile Class<?> serverPlayerClass = null;
    private static volatile boolean serverUsesPlayerObject = false;

    private static final Map<Object, PendingVerification> pendingVerifications = new ConcurrentHashMap<>();
    private static final Map<Object, Boolean> verifiedPlayers = new ConcurrentHashMap<>();

    private CpmPluginBridge() {}

    private static final class PendingVerification {
        final Object playerKey;
        final Object playerObj;
        volatile boolean cpmDetected;
        volatile ScheduledFuture<?> retryTask;
        volatile ScheduledFuture<?> kickTask;

        PendingVerification(Object playerKey, Object playerObj) {
            this.playerKey = playerKey;
            this.playerObj = playerObj;
            this.cpmDetected = false;
        }

        void cancel() {
            if (retryTask != null) retryTask.cancel(false);
            if (kickTask != null) kickTask.cancel(false);
        }
    }

    // =========================================================================
    // Initialization from ICPMPlugin
    // =========================================================================

    public static void initClient(Object clientApi) {
        if (clientApi == null) return;
        try {
            BiConsumer<UUID, Object> handler = CpmPluginBridge::handleServerMessageOnClient;
            Method reg = findMethod(clientApi.getClass(), "registerPluginMessage", String.class, BiConsumer.class, boolean.class);
            if (reg != null) {
                clientMessageSender = reg.invoke(clientApi, CHANNEL_ID, handler, false);
                CpmRedirectConfig.log("[CPM-Custom-Backend] Registered client enforcement channel: " + CHANNEL_ID);
            } else {
                CpmRedirectConfig.log("[CPM-Custom-Backend] Client CPM API does not expose registerPluginMessage (requires CPM 0.6.1+).");
            }
        } catch (Exception e) {
            CpmRedirectConfig.log("[CPM-Custom-Backend] Could not register client enforcement channel: " + e.getMessage());
        }
    }

    public static void initCommon(Object commonApi) {
        if (commonApi == null) return;
        serverCommonApi = commonApi;
        try {
            // Try player-object registration first so we can send targeted messages AND kick if required
            Class<?> playerClass = resolveServerPlayerClass();
            serverPlayerClass = playerClass;
            if (playerClass != null) {
                Method regWithClass = findMethod(
                        commonApi.getClass(),
                        "registerPluginMessage",
                        Class.class,
                        String.class,
                        BiConsumer.class
                );
                if (regWithClass != null) {
                    BiConsumer<Object, Object> handler = CpmPluginBridge::handleClientMessageOnServer;
                    serverMessageSender = regWithClass.invoke(commonApi, playerClass, CHANNEL_ID, handler);
                    serverUsesPlayerObject = true;
                    CpmRedirectConfig.log("[CPM-Custom-Backend] Registered server enforcement channel ("
                            + playerClass.getSimpleName() + "): " + CHANNEL_ID);
                    return;
                }
            }

            // Fallback to UUID overload if available
            Method regUuid = findMethod(commonApi.getClass(), "registerPluginMessage", String.class, BiConsumer.class);
            if (regUuid != null) {
                BiConsumer<Object, Object> handler = CpmPluginBridge::handleClientMessageOnServer;
                serverMessageSender = regUuid.invoke(commonApi, CHANNEL_ID, handler);
                serverUsesPlayerObject = false;
                CpmRedirectConfig.log("[CPM-Custom-Backend] Registered server enforcement channel (UUID): " + CHANNEL_ID);
            }
        } catch (Exception e) {
            CpmRedirectConfig.log("[CPM-Custom-Backend] Could not register server enforcement channel: " + e.getMessage());
        }
    }

    // =========================================================================
    // Client Lifecycle & Message Handling
    // =========================================================================

    public static void onClientConnected() {
        ServerEnforcementState.clearOverride();
        // Send a HELLO slightly after joining so the server pushes enforcement even if join packet arrived early
        SCHEDULER.schedule(() -> {
            if (clientMessageSender == null) return;
            CpmRedirectConfig.ConfigData local = CpmRedirectConfig.get();
            Object tag = createNbtTag();
            if (tag == null) return;
            nbtSetString(tag, "type", "hello");
            nbtSetString(tag, "version", "1.0.1");
            nbtSetBoolean(tag, "allowEnforcement", local.allowServerEnforcement);
            boolean sent = sendClientMessage(tag);
            if (local.debugLogging) {
                CpmRedirectConfig.log("[CPM-Custom-Backend] Sent enforcement HELLO to server (sent=" + sent + ")");
            }
        }, 1500L, TimeUnit.MILLISECONDS);
    }

    public static void onClientDisconnected() {
        ServerEnforcementState.clearOverride();
    }

    private static void handleServerMessageOnClient(UUID senderUuid, Object nbtTag) {
        if (nbtTag == null) return;
        String type = nbtGetString(nbtTag, "type");
        CpmRedirectConfig.ConfigData local = CpmRedirectConfig.get();

        if ("clear".equalsIgnoreCase(type)) {
            ServerEnforcementState.clearOverride();
            return;
        }

        if ("enforce".equalsIgnoreCase(type)) {
            String enforcedUrl = nbtGetString(nbtTag, "redirectUrl");
            String enforcedFallback = nbtGetString(nbtTag, "fallbackUrl");
            String matchUrlsRaw = nbtGetString(nbtTag, "matchUrls");
            List<String> matchUrls = CpmRedirectConfig.parseList(matchUrlsRaw);

            boolean accepted = false;
            boolean cpmDisabled = false;
            if (!local.allowServerEnforcement) {
                ServerEnforcementState.forceDisableCpm(
                        "Server enforces custom paste server (" + enforcedUrl + "), but allowServerEnforcement=false"
                );
                clearClientCpmCache();
                cpmDisabled = true;
            } else {
                accepted = ServerEnforcementState.applyOverride(enforcedUrl, enforcedFallback, matchUrls);
                if (!accepted) {
                    ServerEnforcementState.forceDisableCpm(
                            "Server sent an invalid enforced paste server URL (" + enforcedUrl + ")"
                    );
                    clearClientCpmCache();
                    cpmDisabled = true;
                }
            }

            Object ack = createNbtTag();
            if (ack != null) {
                nbtSetString(ack, "type", "ack");
                nbtSetBoolean(ack, "accepted", accepted);
                nbtSetBoolean(ack, "cpmDisabled", cpmDisabled);
                nbtSetString(ack, "appliedUrl", accepted ? enforcedUrl : "");
                sendClientMessage(ack);
            }
        }
    }

    // =========================================================================
    // Server Lifecycle & Message Handling
    // =========================================================================

    public static void onServerPlayerJoined(Object player) {
        if (player == null) return;
        CpmRedirectConfig.ConfigData cfg = CpmRedirectConfig.get();
        if (!cfg.enforceServerRedirect) return;

        Object key = extractPlayerKey(player);
        verifiedPlayers.remove(key);

        PendingVerification previous = pendingVerifications.remove(key);
        if (previous != null) previous.cancel();

        PendingVerification pv = new PendingVerification(key, player);
        pendingVerifications.put(key, pv);

        // Send initial enforcement payload and record whether CPM was detected on the client
        if (sendEnforceToPlayer(player, cfg) || detectClientHasCpm(player)) {
            pv.cpmDetected = true;
        }
        pv.retryTask = SCHEDULER.schedule(() -> {
            if (!Boolean.TRUE.equals(verifiedPlayers.get(key))) {
                if (sendEnforceToPlayer(player, CpmRedirectConfig.get()) || detectClientHasCpm(player)) {
                    pv.cpmDetected = true;
                }
            }
        }, 2L, TimeUnit.SECONDS);

        if (cfg.requireClientMod) {
            pv.kickTask = SCHEDULER.schedule(() -> {
                if (!Boolean.TRUE.equals(verifiedPlayers.get(key))) {
                    CpmRedirectConfig.ConfigData latest = CpmRedirectConfig.get();
                    boolean clientHasCpm = pv.cpmDetected || detectClientHasCpm(player);
                    if (latest.enforceServerRedirect && latest.requireClientMod) {
                        if (latest.onlyEnforceCpmClients && !clientHasCpm) {
                            if (latest.debugLogging) {
                                CpmRedirectConfig.log(
                                        "[CPM-Custom-Backend] Player " + key
                                                + " does not have CPM installed; allowing join (onlyEnforceCpmClients=true)."
                                );
                            }
                        } else {
                            CpmRedirectConfig.log(
                                    "[CPM-Custom-Backend] Player " + key + " did not acknowledge enforced paste server within "
                                            + latest.enforcementTimeoutSeconds + "s; disconnecting."
                            );
                            kickPlayer(player, latest.kickMessage);
                        }
                    }
                }
                pendingVerifications.remove(key);
            }, cfg.enforcementTimeoutSeconds, TimeUnit.SECONDS);
        }
    }

    public static void onServerPlayerQuit(Object player) {
        if (player == null) return;
        Object key = extractPlayerKey(player);
        PendingVerification pv = pendingVerifications.remove(key);
        if (pv != null) pv.cancel();
        verifiedPlayers.remove(key);
    }

    private static void handleClientMessageOnServer(Object playerOrUuid, Object nbtTag) {
        if (playerOrUuid == null || nbtTag == null) return;
        String type = nbtGetString(nbtTag, "type");
        CpmRedirectConfig.ConfigData cfg = CpmRedirectConfig.get();
        Object key = extractPlayerKey(playerOrUuid);

        if ("hello".equalsIgnoreCase(type)) {
            PendingVerification pv = pendingVerifications.get(key);
            if (pv != null) pv.cpmDetected = true;
            if (cfg.enforceServerRedirect) {
                sendEnforceToPlayer(playerOrUuid, cfg);
            } else {
                sendClearToPlayer(playerOrUuid);
            }
            return;
        }

        if ("ack".equalsIgnoreCase(type)) {
            boolean accepted = nbtGetBoolean(nbtTag, "accepted");
            PendingVerification pv = pendingVerifications.remove(key);
            if (pv != null) pv.cancel();

            if (accepted) {
                verifiedPlayers.put(key, Boolean.TRUE);
                if (cfg.debugLogging) {
                    CpmRedirectConfig.log("[CPM-Custom-Backend] Client acknowledged enforced paste server: " + key);
                }
            } else {
                verifiedPlayers.put(key, Boolean.FALSE);
                Object targetPlayer = (pv != null && pv.playerObj != null) ? pv.playerObj : playerOrUuid;
                CpmRedirectConfig.log("[CPM-Custom-Backend] Client refused enforced paste server (" + key
                        + "); CPM force-disabled on client (vanilla skins only).");
                resetPlayerModelOnServer(targetPlayer);
                if (cfg.enforceServerRedirect && cfg.requireClientMod) {
                    kickPlayer(targetPlayer, cfg.kickMessage);
                }
            }
        }
    }

    public static boolean sendEnforceToPlayer(Object playerTarget, CpmRedirectConfig.ConfigData cfg) {
        return sendEnforceToPlayer(
                playerTarget,
                cfg.redirectUrl,
                cfg.fallbackUrl,
                String.join(",", cfg.matchUrls),
                cfg.requireClientMod
        );
    }

    public static boolean sendEnforceToPlayer(
            Object playerTarget,
            String redirectUrl,
            String fallbackUrl,
            String matchUrlsCsv,
            boolean required
    ) {
        if (serverMessageSender == null || playerTarget == null) return false;
        Object tag = createNbtTag();
        if (tag == null) return false;
        nbtSetString(tag, "type", "enforce");
        nbtSetString(tag, "redirectUrl", redirectUrl);
        nbtSetString(tag, "fallbackUrl", fallbackUrl);
        nbtSetString(tag, "matchUrls", matchUrlsCsv);
        nbtSetBoolean(tag, "required", required);
        return sendServerMessage(playerTarget, tag);
    }

    public static boolean sendClearToPlayer(Object playerTarget) {
        if (serverMessageSender == null || playerTarget == null) return false;
        Object tag = createNbtTag();
        if (tag == null) return false;
        nbtSetString(tag, "type", "clear");
        return sendServerMessage(playerTarget, tag);
    }

    public static int getVerifiedPlayerCount() {
        int count = 0;
        for (Boolean v : verifiedPlayers.values()) {
            if (Boolean.TRUE.equals(v)) count++;
        }
        return count;
    }

    // =========================================================================
    // Reflection Helpers (CPM NBT, MessageSender, Cross-Version Kick)
    // =========================================================================

    private static boolean sendClientMessage(Object nbtTag) {
        if (clientMessageSender == null || nbtTag == null) return false;
        try {
            Method m = findMethodByArity(clientMessageSender.getClass(), "sendMessage", 1);
            if (m != null) {
                Object res = m.invoke(clientMessageSender, nbtTag);
                return !(res instanceof Boolean) || (Boolean) res;
            }
        } catch (Exception e) {
            if (CpmRedirectConfig.get().debugLogging) {
                CpmRedirectConfig.log("[CPM-Custom-Backend] sendMessage failed: " + e.getMessage());
            }
        }
        return false;
    }

    private static boolean sendServerMessage(Object playerTarget, Object nbtTag) {
        if (serverMessageSender == null || playerTarget == null || nbtTag == null) return false;
        try {
            Object target = serverUsesPlayerObject ? playerTarget : extractPlayerKey(playerTarget);
            Method m = findMethodByArity(serverMessageSender.getClass(), "sendMessageTo", 2);
            if (m != null) {
                Object res = m.invoke(serverMessageSender, target, nbtTag);
                return !(res instanceof Boolean) || (Boolean) res;
            }
        } catch (Exception e) {
            if (CpmRedirectConfig.get().debugLogging) {
                CpmRedirectConfig.log("[CPM-Custom-Backend] sendMessageTo failed: " + e.getMessage());
            }
        }
        return false;
    }

    private static void clearClientCpmCache() {
        try {
            Class<?> clientAccess = Class.forName("com.tom.cpm.shared.MinecraftClientAccess");
            Object instance = clientAccess.getMethod("get").invoke(null);
            if (instance == null) return;
            Object loader = instance.getClass().getMethod("getDefinitionLoader").invoke(instance);
            if (loader == null) return;
            for (String mName : new String[]{"clearCache", "clearServerData"}) {
                Method m = findMethod(loader.getClass(), mName);
                if (m != null) {
                    m.invoke(loader);
                }
            }
        } catch (Exception ignored) {
        }
    }

    /**
     * Checks whether a connected player has Customizable Player Models (CPM) installed on their client:
     * 1. On Fabric/Forge/NeoForge: inspects CPM's mixed-in ServerNetH#cpm$hasMod() on ServerPlayer.connection.
     * 2. On Paper/Spigot/Bukkit: inspects Player#getListeningPluginChannels() for any "cpm:" channel.
     */
    public static boolean detectClientHasCpm(Object player) {
        if (player == null) return false;
        try {
            // 1. Check ServerPlayer.connection -> ServerNetH.cpm$hasMod()
            for (String fieldName : new String[]{"connection", "networkHandler", "field_13987", "f_8906_"}) {
                try {
                    java.lang.reflect.Field f = player.getClass().getField(fieldName);
                    Object conn = f.get(player);
                    if (conn != null) {
                        Method hasMod = findMethod(conn.getClass(), "cpm$hasMod");
                        if (hasMod != null) {
                            Object res = hasMod.invoke(conn);
                            if (res instanceof Boolean && (Boolean) res) {
                                return true;
                            }
                        }
                    }
                } catch (NoSuchFieldException ignored) {
                }
            }

            // 2. Check Bukkit/Paper Player#getListeningPluginChannels() for "cpm:*"
            Method getChannels = findMethod(player.getClass(), "getListeningPluginChannels");
            if (getChannels != null) {
                Object res = getChannels.invoke(player);
                if (res instanceof Iterable<?>) {
                    for (Object ch : (Iterable<?>) res) {
                        if (ch != null && String.valueOf(ch).toLowerCase().startsWith("cpm:")) {
                            return true;
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private static void resetPlayerModelOnServer(Object player) {
        if (serverCommonApi == null || serverPlayerClass == null || player == null) return;
        if (!serverPlayerClass.isInstance(player)) return;
        try {
            Method resetMethod = serverCommonApi.getClass().getMethod("resetPlayerModel", Class.class, Object.class);
            resetMethod.invoke(serverCommonApi, serverPlayerClass, player);
        } catch (Exception ignored) {
        }
    }

    private static void kickPlayer(Object player, String message) {
        if (player == null) return;
        try {
            // 1. Paper / Spigot / Bukkit Player.kickPlayer(String)
            Method kickBukkit = findMethod(player.getClass(), "kickPlayer", String.class);
            if (kickBukkit != null) {
                kickBukkit.invoke(player, message);
                return;
            }

            // 2. Vanilla / Fabric / Forge / NeoForge ServerPlayer.connection.disconnect(Component)
            Object connection = null;
            for (String fieldName : new String[]{"connection", "networkHandler", "field_13987", "f_8906_"}) {
                try {
                    java.lang.reflect.Field f = player.getClass().getField(fieldName);
                    connection = f.get(player);
                    if (connection != null) break;
                } catch (NoSuchFieldException ignored) {
                }
            }
            if (connection != null) {
                Object component = createVanillaTextComponent(message);
                if (component != null) {
                    for (Method m : connection.getClass().getMethods()) {
                        if (("disconnect".equals(m.getName()) || "method_14367".equals(m.getName()) || "m_9942_".equals(m.getName()))
                                && m.getParameterCount() == 1
                                && m.getParameterTypes()[0].isInstance(component)) {
                            m.invoke(connection, component);
                            return;
                        }
                    }
                }
            }
            CpmRedirectConfig.log("[CPM-Custom-Backend] Unable to auto-kick player on this MC runtime; please kick manually if needed.");
        } catch (Exception e) {
            CpmRedirectConfig.log("[CPM-Custom-Backend] Failed to disconnect unverified player: " + e.getMessage());
        }
    }

    private static Object createVanillaTextComponent(String text) {
        // Official / NeoForge / MC 26.1+ (unobfuscated) Component.literal(String)
        String[] classCandidates = {
                "net.minecraft.network.chat.Component",
                "net.minecraft.class_2561"
        };
        String[] methodCandidates = {"literal", "method_43470", "m_237113_"};
        for (String clsName : classCandidates) {
            try {
                Class<?> cls = Class.forName(clsName);
                for (String mName : methodCandidates) {
                    try {
                        Method m = cls.getMethod(mName, String.class);
                        return m.invoke(null, text);
                    } catch (NoSuchMethodException ignored) {
                    }
                }
            } catch (ClassNotFoundException ignored) {
            } catch (Exception ignored) {
            }
        }
        return null;
    }

    private static Class<?> resolveServerPlayerClass() {
        for (String candidate : new String[]{
                "org.bukkit.entity.Player",
                "net.minecraft.world.entity.player.Player",
                "net.minecraft.class_1657"
        }) {
            try {
                return Class.forName(candidate);
            } catch (ClassNotFoundException ignored) {
            }
        }
        return null;
    }

    private static Object extractPlayerKey(Object playerOrUuid) {
        if (playerOrUuid instanceof UUID) return playerOrUuid;
        for (String getter : new String[]{"getUniqueId", "getUUID", "method_5667", "m_20148_"}) {
            try {
                Method m = playerOrUuid.getClass().getMethod(getter);
                Object res = m.invoke(playerOrUuid);
                if (res instanceof UUID) return res;
            } catch (Exception ignored) {
            }
        }
        return playerOrUuid;
    }

    private static Object createNbtTag() {
        try {
            Class<?> cls = Class.forName("com.tom.cpl.nbt.NBTTagCompound");
            return cls.getDeclaredConstructor().newInstance();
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

    private static Method findMethod(Class<?> cls, String name, Class<?>... params) {
        try {
            return cls.getMethod(name, params);
        } catch (NoSuchMethodException e) {
            return null;
        }
    }

    private static Method findMethodByArity(Class<?> cls, String name, int arity) {
        for (Method m : cls.getMethods()) {
            if (m.getName().equals(name) && m.getParameterCount() == arity) {
                return m;
            }
        }
        return null;
    }
}
