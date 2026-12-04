/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPublicAddress } from "./protocol";

const ID = /^\d{17,20}$/;
const NONCE = /^[a-f0-9]{24}$/;
const HASH = /^[a-f0-9]{64}$/;
export interface Receipt {
    code: number;
    nonce: string;
    inviter: string;
    recipient: string;
    channelId: string;
    digest: string;
    address: string;
}
export function isReceipt(text: string): boolean { return text.startsWith("e2einv:accept:"); }
export function buildReceipt(receipt: Receipt): string {
    if (![receipt.inviter, receipt.recipient, receipt.channelId].every(id => ID.test(id)) || !NONCE.test(receipt.nonce) || !HASH.test(receipt.digest) || !isPublicAddress(receipt.code, receipt.address)) throw new Error("Invalid acceptance metadata.");
    const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(receipt.address))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const text = `e2einv:accept:${receipt.code}:${receipt.nonce}:${receipt.inviter}:${receipt.recipient}:${receipt.channelId}:${receipt.digest}~${encoded}`;
    if (text.length > 1800) throw new Error("Acceptance exceeds the message limit.");
    return text;
}
export function parseReceipt(text: string): Receipt | undefined {
    if (!isReceipt(text) || text.length > 1800) return;
    const [head, address, extra] = text.split("~");
    if (extra !== undefined || !address || !/^[A-Za-z0-9_-]+$/.test(address)) return;
    const fields = head.slice("e2einv:accept:".length).split(":");
    if (fields.length !== 6) return;
    const [code, nonce, inviter, recipient, channelId, digest] = fields;
    if (!/^\d{1,5}$/.test(code) || !NONCE.test(nonce) || ![inviter, recipient, channelId].every(id => ID.test(id)) || !HASH.test(digest)) return;
    try {
        const decoded = new TextDecoder("utf8", { fatal: true }).decode(Uint8Array.from(atob(address.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0)));
        if (isPublicAddress(Number(code), decoded)) return { code: Number(code), nonce, inviter, recipient, channelId, digest, address: decoded };
    } catch { /* malformed input */ }
}
export interface Control { v: 1; kind: "proof" | "ack"; nonce: string; proof: string; }
export function buildControl(control: Control): string { return "e2e-control:" + JSON.stringify(control); }
export function parseControl(text: string): Control | undefined {
    if (!text.startsWith("e2e-control:") || text.length > 300) return;
    try {
        const value = JSON.parse(text.slice("e2e-control:".length));
        if (value?.v === 1 && (value.kind === "proof" || value.kind === "ack") && NONCE.test(value.nonce) && NONCE.test(value.proof)) return value;
    } catch { /* malformed input */ }
}
export async function proofDigest(proof: string): Promise<string> {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(proof));
    return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, "0")).join("");
}
