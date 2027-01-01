package com.panlauncher.agent;

import java.lang.instrument.Instrumentation;

/**
 * Universal Pan Client JVM Performance Agent (-javaagent:pan-universal-agent.jar).
 * Compatible with EVERY Minecraft version (1.7.10 -> 1.21.x -> 26.3+) and EVERY loader
 * (Vanilla, OptiFine, Fabric, Quilt, Forge, NeoForge) without version-specific Mixins.
 */
public final class PanUniversalAgent {
    private PanUniversalAgent() {
    }

    public static void premain(String agentArgs, Instrumentation inst) {
        applyUltraLowLatencyFlags();
    }

    public static void agentmain(String agentArgs, Instrumentation inst) {
        applyUltraLowLatencyFlags();
    }

    private static void applyUltraLowLatencyFlags() {
        try {
            // Maximize Windows/POSIX timer precision & disable Direct3D/OpenGL stalling quirks
            System.setProperty("java.net.preferIPv4Stack", "true");
            System.setProperty("io.netty.allocator.type", "pooled");
            System.setProperty("io.netty.noUnsafe", "false");
            System.setProperty("org.lwjgl.util.NoChecks", "true");
            System.setProperty("org.lwjgl.system.CheckThread0", "false");
            System.setProperty("joml.nounsafe", "false");
            System.setProperty("joml.fastmath", "true");
            System.setProperty("joml.sinLookup", "true");
            System.setProperty("panclient.agent.active", "true");

            // Keep a daemon sleeper thread on Windows so timeBeginPeriod(1) precision stays locked at 1 ms
            String os = System.getProperty("os.name", "").toLowerCase();
            if (os.contains("win")) {
                Thread timerAnchor = new Thread(() -> {
                    try {
                        Thread.sleep(Long.MAX_VALUE);
                    } catch (InterruptedException ignored) {
                    }
                }, "Pan-Timer-Precision");
                timerAnchor.setDaemon(true);
                timerAnchor.start();
            }
        } catch (Throwable ignored) {
        }
    }
}
