/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export async function sha256(message: string) {
    return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(message)));
}

function hex(buffer: ArrayBuffer) {
    return Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, "0")).join("");
}

async function derive(password: string, salt: Uint8Array<ArrayBuffer>) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600_000 }, key, 256));
}

export async function hashPassword(password: string) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    return `pbkdf2$${hex(salt.buffer)}$${await derive(password, salt)}`;
}

export async function verifyPassword(password: string, stored: string | undefined) {
    if (!password || password.length > 1024 || !stored) return false;
    if (/^[a-f0-9]{64}$/i.test(stored)) return await sha256(password) === stored;
    const parts = /^pbkdf2\$([a-f0-9]{32})\$([a-f0-9]{64})$/.exec(stored);
    if (!parts) return false;
    const salt = Uint8Array.from(parts[1].match(/../g) ?? [], byte => parseInt(byte, 16));
    return await derive(password, salt) === parts[2];
}
