/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isObject } from "@utils/misc";
import { Constants, RestAPI } from "@webpack/common";

export interface CosmeticConfig extends Record<string, unknown> {
    skuId: string;
    title?: string;
    thumbnailPreviewSrc?: string;
    asset?: string;
    palette?: string;
    label?: string;
    layers?: unknown[];
    inner_width?: number;
    overflow_top?: number;
    overflow_bottom?: number;
    overflow_horizontal?: number;
}

interface Product {
    sku_id: string;
    name: string;
    type: number;
    items: Array<Record<string, unknown>>;
}

export function normalizeCosmeticConfig(value: unknown, type: "effect" | "frame"): CosmeticConfig | undefined {
    if (!isObject(value)) return undefined;
    const config = value as Record<string, unknown>;
    const layers = config[type === "effect" ? "effects" : "layers"];
    if (typeof config.skuId !== "string" || !config.skuId || !Array.isArray(layers) || !layers.length || !layers.every(isObject)) return undefined;
    for (const key of ["inner_width", "innerWidth", "overflow_top", "overflowTop", "overflow_bottom", "overflowBottom", "overflow_horizontal", "overflowHorizontal"]) {
        if (config[key] != null && (typeof config[key] !== "number" || !Number.isFinite(config[key]))) return undefined;
    }
    return config as CosmeticConfig;
}

function isProduct(value: unknown): value is Product {
    if (!isObject(value)) return false;
    const product = value as Record<string, unknown>;
    return typeof product.sku_id === "string" && typeof product.name === "string" && typeof product.type === "number"
        && Array.isArray(product.items) && product.items.length > 0 && product.items.every(isObject);
}

export interface Cosmetics {
    decorations: Array<{ asset: string; skuId: string; name: string; animated: boolean; }>;
    effects: Array<{ id: string; skuId: string; config: CosmeticConfig; }>;
    nameplates: Array<{ name: string; src: string; asset: string; skuId: string; palette: string; label: string; }>;
    frames: Array<{ skuId: string; name: string; config: CosmeticConfig; }>;
}

const normalizedDecorations = new WeakMap<object, { asset: string; skuId: string; animated: boolean; }>();

export function normalizeAvatarDecoration(value: unknown): { asset: string; skuId: string; animated: boolean; } | undefined {
    if (!isObject(value)) return undefined;
    const decoration = value as Record<string, unknown>;
    if (typeof decoration.asset !== "string" || !decoration.asset) return undefined;
    const { asset } = decoration;
    const skuId = typeof decoration.skuId === "string" ? decoration.skuId : asset;
    const animated = typeof decoration.animated === "boolean" ? decoration.animated : asset.startsWith("a_");
    const cached = normalizedDecorations.get(value);
    if (cached?.asset === asset && cached.skuId === skuId && cached.animated === animated) return cached;
    const normalized = { asset, skuId, animated };
    normalizedDecorations.set(value, normalized);
    return normalized;
}

export async function loadCosmetics(): Promise<Cosmetics> {
    const response = await RestAPI.get({
        url: Constants.Endpoints.COLLECTIBLES_CATEGORIES_V2,
        query: { variants_return_style: 2, include_bundles: true, include_dynamic_blocks: true },
    });
    const categories: unknown[] = Array.isArray(response.body?.categories) ? response.body.categories : [];
    const products = categories.flatMap(category => {
        if (!isObject(category) || !("products" in category) || !Array.isArray(category.products)) return [];
        return category.products.filter(isProduct);
    });
    return {
        decorations: products.filter(p => p.type === 0 && typeof p.items[0].asset === "string").map(p => ({
            asset: p.items[0].asset as string, skuId: p.sku_id, name: p.name, animated: (p.items[0].asset as string).startsWith("a_"),
        })),
        effects: products.filter(p => p.type === 1).flatMap(p => {
            const config = normalizeCosmeticConfig({ ...p.items[0], skuId: p.sku_id }, "effect");
            return config ? [{ id: p.sku_id, skuId: p.sku_id, config }] : [];
        }),
        nameplates: products.filter(p => p.type === 2 && typeof p.items[0].asset === "string").map(p => ({
            name: p.name, src: `https://cdn.discordapp.com/media/v1/collectibles-shop/${p.sku_id}/static`,
            asset: p.items[0].asset as string, skuId: typeof p.items[0].sku_id === "string" ? p.items[0].sku_id : p.sku_id,
            palette: typeof p.items[0].palette === "string" ? p.items[0].palette : "", label: typeof p.items[0].label === "string" ? p.items[0].label : p.name,
        })),
        frames: products.filter(p => p.type === 3).flatMap(p => {
            const config = normalizeCosmeticConfig({
                ...p.items[0], skuId: p.sku_id, innerWidth: p.items[0].inner_width,
                overflowTop: p.items[0].overflow_top, overflowBottom: p.items[0].overflow_bottom, overflowHorizontal: p.items[0].overflow_horizontal,
            }, "frame");
            return config ? [{ skuId: p.sku_id, name: p.name, config }] : [];
        }),
    };
}
