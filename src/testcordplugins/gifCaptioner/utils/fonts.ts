/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Load a font from a data URL or URL
export async function addFont(fontData: string | ArrayBuffer, fontFamily: string): Promise<void> {
    let createdBlobUrl: string | null = null;
    try {
        let fontSource: string;
        if (typeof fontData === "string") {
            fontSource = fontData;
        } else {
            // Convert ArrayBuffer to object URL
            const blob = new Blob([fontData], { type: "font/otf" });
            createdBlobUrl = URL.createObjectURL(blob);
            fontSource = createdBlobUrl;
        }

        const font = new FontFace(fontFamily, `url(${fontSource})`);
        await font.load();
        document.fonts.add(font);
    } catch (error) {
        console.error(`Failed to load font ${fontFamily}:`, error);
    } finally {
        if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl);
    }
}
