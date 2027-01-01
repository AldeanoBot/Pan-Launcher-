package com.panlauncher.client.util;

/**
 * 16-bit precomputed trigonometric lookup table (65,536 entries).
 * Eliminates expensive StrictMath/Math trig calls inside hot chunk, entity,
 * particle, and camera update loops across every frame.
 */
public final class FastMathLut {
    private static final int TABLE_SIZE = 65536;
    private static final int TABLE_MASK = TABLE_SIZE - 1;
    private static final float RAD_TO_INDEX = (float) (TABLE_SIZE / (Math.PI * 2.0));
    private static final int COS_OFFSET = TABLE_SIZE >> 2;
    private static final float[] SIN_TABLE = new float[TABLE_SIZE];

    static {
        for (int i = 0; i < TABLE_SIZE; i++) {
            SIN_TABLE[i] = (float) Math.sin((i * Math.PI * 2.0) / TABLE_SIZE);
        }
        SIN_TABLE[0] = 0.0F;
        SIN_TABLE[COS_OFFSET] = 1.0F;
        SIN_TABLE[TABLE_SIZE >> 1] = 0.0F;
        SIN_TABLE[(TABLE_SIZE * 3) >> 2] = -1.0F;
    }

    private FastMathLut() {
    }

    public static float sin(float radians) {
        return SIN_TABLE[(int) (radians * RAD_TO_INDEX) & TABLE_MASK];
    }

    public static float cos(float radians) {
        return SIN_TABLE[((int) (radians * RAD_TO_INDEX) + COS_OFFSET) & TABLE_MASK];
    }
}
