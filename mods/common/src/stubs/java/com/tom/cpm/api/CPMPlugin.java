package com.tom.cpm.api;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/**
 * Compile-only stub for CPM's @CPMPlugin annotation (auto-discovered on Forge & NeoForge).
 * Excluded from packaged JARs.
 */
@Retention(RetentionPolicy.RUNTIME)
@Target(ElementType.TYPE)
public @interface CPMPlugin {
}
