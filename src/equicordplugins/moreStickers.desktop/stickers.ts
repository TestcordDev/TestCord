/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";

import { removeRecentStickerByPackId } from "./components";
import { DynamicPackSetMeta, DynamicStickerPackMeta, Sticker, StickerPack, StickerPackMeta } from "./types";
import { Mutex, Native, nativeFetch } from "./utils";

const mutex = new Mutex();

const PACKS_KEY = "MoreStickers:Packs";
const DYNAMIC_PACK_SET_METAS_KEY = "MoreStickers:DynamicPackSetMetas";

/**
  * Convert StickerPack to StickerPackMeta
  *
  * @param {StickerPack} sp The StickerPack to convert.
  * @return {StickerPackMeta} The sticker pack metadata.
  */
function stickerPackToMeta(sp: StickerPack): StickerPackMeta {
    return {
        id: sp.id,
        title: sp.title = sp.title === "null" ? sp.id.match(/\d+/)?.[0] ?? sp.id : sp.title,
        author: sp.author,
        logo: sp.logo,
        dynamic: sp.dynamic,
    };
}

/**
  * Save a sticker pack to the DataStore
  *
  * @param {StickerPack} sp The StickerPack to save.
  * @return {Promise<void>}
  */
export async function saveStickerPack(sp: StickerPack, packsKey: string = PACKS_KEY): Promise<void> {
    const meta = stickerPackToMeta(sp);

    await Promise.all([
        DataStore.set(`${sp.id}`, sp),
        (async () => {
            const unlock = await mutex.lock();

            try {
                let packs = (await DataStore.get(packsKey) ?? null) as (StickerPackMeta[] | null);
                if (packs?.some(p => p.id === sp.id)) {
                    packs = packs.map(p => p.id === sp.id ? meta : p);
                } else {
                    packs = packs === null ? [meta] : [...packs, meta];
                }
                await DataStore.set(packsKey, packs);
            } finally {
                unlock();
            }
        })()
    ]);
}

/**
  * Get sticker packs' metadata from the DataStore
  *
  * @return {Promise<StickerPackMeta[]>}
  */
export async function getStickerPackMetas(packsKey: string | undefined = PACKS_KEY): Promise<StickerPackMeta[]> {
    const packs = (await DataStore.get(packsKey)) ?? null as (StickerPackMeta[] | null);
    return packs ?? [];
}

/**
 * Get a sticker pack from the DataStore
 *
 * @param {string} id The id of the sticker pack.
 * @return {Promise<StickerPack | null>}
 * */
export async function getStickerPack(id: string): Promise<StickerPack | null> {
    return (await DataStore.get(id)) ?? null as StickerPack | null;
}

/**
 * Get a sticker pack meta from the DataStore
 *
 * @param {string} id The id of the sticker pack.
 * @return {Promise<StickerPackMeta | null>}
 * */
export async function getStickerPackMeta(id: string): Promise<StickerPackMeta | null> {
    const sp = await getStickerPack(id);
    return sp ? stickerPackToMeta(sp) : null;
}

/**
 * Delete a sticker pack from the DataStore
 *
 * @param {string} id The id of the sticker pack.
 * @return {Promise<void>}
 * */
export async function deleteStickerPack(id: string, packsKey: string = PACKS_KEY): Promise<void> {
    await Promise.all([
        DataStore.del(id),
        removeRecentStickerByPackId(id),
        (async () => {
            const unlock = await mutex.lock();

            try {
                const packs = (await DataStore.get(packsKey) ?? null) as (StickerPackMeta[] | null);
                if (packs === null) return;
                await DataStore.set(packsKey, packs.filter(p => p.id !== id));
            } finally {
                unlock();
            }
        })()
    ]);
}

export async function getDynamicStickerPack(dspm: DynamicStickerPackMeta): Promise<StickerPack | null> {
    const dsp = await nativeFetch(dspm.dynamic.refreshUrl, {
        headers: dspm.dynamic.authHeaders,
    });
    if (!dsp.ok) return null;
    return await dsp.json();
}

export async function getDynamicPackSetMetas(dpsmKey: string = DYNAMIC_PACK_SET_METAS_KEY): Promise<DynamicPackSetMeta[] | null> {
    return (await DataStore.get(dpsmKey)) ?? null as DynamicPackSetMeta[] | null;
}

function hasDynamicPackSetMeta(dpsm: DynamicPackSetMeta, metas?: DynamicPackSetMeta[] | null): boolean {
    return !!metas?.some(m => m.id === dpsm.id);
}

export async function fetchDynamicPackSetMeta(dpsm: DynamicPackSetMeta): Promise<DynamicPackSetMeta | null> {
    const dpsm_ = await nativeFetch(dpsm.refreshUrl, {
        headers: dpsm.authHeaders,
    });
    if (!dpsm_.ok) return null;

    const dpsmData = await dpsm_.json();
    return dpsmData as DynamicPackSetMeta;
}

export async function refreshDynamicPackSet(old: DynamicPackSetMeta, _new: DynamicPackSetMeta): Promise<void> {
    const oldPacks = old.packs.map(p => p.id);
    const newPacks = _new.packs.map(p => p.id);

    const toRemove = oldPacks.filter(p => !newPacks.includes(p));
    const toAdd = newPacks.filter(p => !oldPacks.includes(p));

    await Promise.all([
        ...toRemove.map(id => deleteStickerPack(id)),
        ...toAdd.map(id => getDynamicStickerPack(_new.packs.find(p => p.id === id)!).then(sp => sp && saveStickerPack(sp)))
    ]);
}

export async function saveDynamicPackSetMeta(dpsm: DynamicPackSetMeta, dpsmKey: string = DYNAMIC_PACK_SET_METAS_KEY): Promise<void> {
    let metas = (await DataStore.get(dpsmKey) ?? null) as (DynamicPackSetMeta[] | null);
    if (hasDynamicPackSetMeta(dpsm, metas)) {
        await refreshDynamicPackSet(metas!.find(m => m.id === dpsm.id)!, dpsm);
        metas = metas!.map(m => m.id === dpsm.id ? dpsm : m);
    }

    const unlock = await mutex.lock();
    try {
        await DataStore.set(dpsmKey, metas === null ? [dpsm] : metas);
    } finally {
        unlock();
    }
}

export async function fetchAndRefreshDynamicPackSet(dpsm: DynamicPackSetMeta, dpsmKey: string = DYNAMIC_PACK_SET_METAS_KEY): Promise<void> {
    const _new = await fetchDynamicPackSetMeta(dpsm);
    if (!_new) return;

    await saveDynamicPackSetMeta(_new, dpsmKey);
}

function toStickerPackId(packageIdx: string): string {
    return "MoreStickers:DCCON:Pack:" + packageIdx;
}

/**
 * Fetch a DCCON package through the native helper (cookie bootstrap, detailed package lookup and
 * on-disk image cache live in native.ts) and convert it into the plugin's own pack shape. Images are
 * inlined as data URLs so the existing picker/upload flow (nativeFetch + resizeImage) works unchanged.
 */
export async function addDcconStickerPack(packageIdx: string): Promise<StickerPack> {
    const normalizedPackageIdx = packageIdx.trim();
    const pkg = await Native.fetchDcconPackage(normalizedPackageIdx);
    const packId = toStickerPackId(normalizedPackageIdx);
    const toSticker = (image: { title: string; path: string; ext: string; data: string; mimeType: string; }): Sticker => ({
        id: `${packId}:${image.path}`,
        image: `data:${image.mimeType};base64,${image.data}`,
        title: image.title,
        stickerPackId: packId,
        filename: `${image.path}.${image.ext}`,
        // dccon serves animated stickers as .gif; the existing FFmpeg path converts them losslessly enough
        isAnimated: image.ext.toLowerCase() === "gif"
    });

    const stickerPack: StickerPack = {
        id: packId,
        title: pkg.title,
        author: { name: "DCCON", url: "https://dccon.dcinside.com/" },
        logo: toSticker(pkg.icon),
        stickers: pkg.stickers.map(toSticker)
    };

    await saveStickerPack(stickerPack);
    return stickerPack;
}
