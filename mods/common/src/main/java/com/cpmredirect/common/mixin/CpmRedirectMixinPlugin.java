package com.cpmredirect.common.mixin;

import com.cpmredirect.common.CpmRedirectConfig;
import org.objectweb.asm.tree.ClassNode;
import org.spongepowered.asm.mixin.extensibility.IMixinConfigPlugin;
import org.spongepowered.asm.mixin.extensibility.IMixinInfo;

import java.util.List;
import java.util.Set;

/**
 * Mixin config plugin that initializes config/cpm-custom-backend.properties early
 * and only applies CPM mixins when Customizable Player Models is actually installed.
 */
public class CpmRedirectMixinPlugin implements IMixinConfigPlugin {
    private boolean cpmPresent = false;

    @Override
    public void onLoad(String mixinPackage) {
        // Ensure config file is created immediately on first launch
        CpmRedirectConfig.get();

        // Check if CPM is on the classpath without loading/initializing its classes
        ClassLoader cl = CpmRedirectMixinPlugin.class.getClassLoader();
        cpmPresent = cl.getResource("com/tom/cpm/shared/paste/PasteClient.class") != null
                || cl.getResource("com/tom/cpm/shared/io/HTTPIO.class") != null;

        if (!cpmPresent) {
            CpmRedirectConfig.log(
                    "[CPM-Custom-Backend] Customizable Player Models (CPM) was not detected; mixins disabled."
            );
        }
    }

    @Override
    public String getRefMapperConfig() {
        return null;
    }

    @Override
    public boolean shouldApplyMixin(String targetClassName, String mixinClassName) {
        return cpmPresent;
    }

    @Override
    public void acceptTargets(Set<String> myTargets, Set<String> otherTargets) {
        // No-op
    }

    @Override
    public List<String> getMixins() {
        return null;
    }

    @Override
    public void preApply(String targetClassName, ClassNode targetClass, String mixinClassName, IMixinInfo mixinInfo) {
        // No-op
    }

    @Override
    public void postApply(String targetClassName, ClassNode targetClass, String mixinClassName, IMixinInfo mixinInfo) {
        // No-op
    }
}
