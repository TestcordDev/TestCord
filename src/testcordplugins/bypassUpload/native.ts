/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { readCappedText, safeFetch } from "@main/utils/safeFetch";

const UPLOAD_TIMEOUT_MS = 5 * 60 * 1000;

export async function uploadFileToGofileNative(_, url: string, fileBuffer: ArrayBuffer, fileName: string, fileType: string, token?: string): Promise<any> {
    try {
        const formData = new FormData();

        const file = new Blob([fileBuffer], { type: fileType });
        formData.append("file", new File([file], fileName));

        if (token) {
            formData.append("token", token);
        }

        const options: RequestInit = {
            method: "POST",
            body: formData,
            signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
        };

        const response = await safeFetch(url, { ...options, allowedHosts: ["gofile.io"] });
        return JSON.parse(await readCappedText(response));
    } catch (error) {
        console.error("Error during fetch request:", error);
        throw error;
    }
}

export async function uploadFileToCatboxNative(_, url: string, fileBuffer: ArrayBuffer, fileName: string, fileType: string, userHash: string): Promise<string> {
    try {
        const formData = new FormData();
        formData.append("reqtype", "fileupload");

        const file = new Blob([fileBuffer], { type: fileType });
        formData.append("fileToUpload", new File([file], fileName));

        formData.append("userhash", userHash);

        const options: RequestInit = {
            method: "POST",
            body: formData,
            signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
        };

        const response = await safeFetch(url, { ...options, allowedHosts: ["catbox.moe"] });
        return await readCappedText(response);
    } catch (error) {
        console.error("Error during fetch request:", error);
        throw error;
    }
}

export async function uploadFileToLitterboxNative(_, fileBuffer: ArrayBuffer, fileName: string, fileType: string, time: string): Promise<string> {
    try {
        const formData = new FormData();

        formData.append("reqtype", "fileupload");

        const file = new Blob([fileBuffer], { type: fileType });
        formData.append("fileToUpload", new File([file], fileName));

        formData.append("time", time);

        const options: RequestInit = {
            method: "POST",
            body: formData,
            signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
        };

        const response = await safeFetch("https://litterbox.catbox.moe/resources/internals/api.php", {
            ...options,
            allowedHosts: ["catbox.moe"],
        });
        return await readCappedText(response);
    } catch (error) {
        console.error("Error during fetch request:", error);
        throw error;
    }
}

export async function uploadFileCustomNative(_, url: string, fileBuffer: ArrayBuffer, fileName: string, fileType: string, fileFormName: string, customArgs: Record<string, string>, customHeaders: Record<string, string>, responseType: string, urlPath: string[]): Promise<string> {
    try {
        const formData = new FormData();

        const file = new Blob([fileBuffer], { type: fileType });
        formData.append(fileFormName, new File([file], fileName));

        for (const [key, value] of Object.entries(customArgs ?? {})) {
            formData.append(key, value);
        }

        const sanitizedHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(customHeaders ?? {})) {
            if (!k || k.toLowerCase() === "content-type") continue;
            sanitizedHeaders[k] = String(v);
        }

        const headers = new Headers(sanitizedHeaders);

        const uploadResponse = await safeFetch(url, {
            method: "POST",
            body: formData,
            headers,
            signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
        });

        if (!uploadResponse.ok) {
            throw new Error(`HTTP error! status: ${uploadResponse.status}, statusText: ${uploadResponse.statusText}`);
        }

        const rawText = await readCappedText(uploadResponse);
        let finalUrl = "";
        if (responseType === "JSON") {
            let current: any = JSON.parse(rawText);
            for (const key of urlPath) {
                if (
                    current == null ||
                    typeof current !== "object" ||
                    key === "__proto__" ||
                    key === "constructor" ||
                    key === "prototype" ||
                    !Object.prototype.hasOwnProperty.call(current, key)
                ) {
                    throw new Error(`Invalid URL path: ${urlPath.join(".")}`);
                }
                current = current[key];
            }
            if (typeof current !== "string") {
                throw new Error(`Invalid URL path: ${urlPath.join(".")}`);
            }
            finalUrl = current.trim();
        } else {
            finalUrl = rawText.trim();
        }

        return finalUrl;
    } catch (error) {
        console.error("Error during fetch request:", error);
        throw error;
    }
}
