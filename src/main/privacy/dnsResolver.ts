/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { assertSafeUrl } from "@main/utils/safeFetch";
import { app, net } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { connect as tlsConnect } from "tls";

import { SETTINGS_DIR } from "../utils/constants";

const PRIVACY_SETTINGS_FILE = join(SETTINGS_DIR, "privacy.json");

const VERIFY_HOSTNAME = "discord.com";
const VERIFY_TIMEOUT_MS = 2000;

export interface DnsProviderConfig {
    doh: string;
    fallback: string;
    dot?: string;
}

export const DNS_PROVIDERS: Record<string, DnsProviderConfig> = {
    "Cloudflare 1.1.1.1": { doh: "https://cloudflare-dns.com/dns-query", fallback: "1.1.1.1", dot: "cloudflare-dns.com" },
    "Cloudflare Security (Malware)": { doh: "https://security.cloudflare-dns.com/dns-query", fallback: "1.1.1.2", dot: "security.cloudflare-dns.com" },
    "Cloudflare Family": { doh: "https://family.cloudflare-dns.com/dns-query", fallback: "1.1.1.3", dot: "family.cloudflare-dns.com" },
    "Mullvad Adblock": { doh: "https://adblock.dns.mullvad.net/dns-query", fallback: "194.242.2.3", dot: "adblock.dns.mullvad.net" },
    "Mullvad Base": { doh: "https://base.dns.mullvad.net/dns-query", fallback: "194.242.2.4", dot: "base.dns.mullvad.net" },
    "Mullvad Extended": { doh: "https://extended.dns.mullvad.net/dns-query", fallback: "194.242.2.5", dot: "extended.dns.mullvad.net" },
    "Mullvad Family": { doh: "https://family.dns.mullvad.net/dns-query", fallback: "194.242.2.6", dot: "family.dns.mullvad.net" },
    "Mullvad All": { doh: "https://all.dns.mullvad.net/dns-query", fallback: "194.242.2.9", dot: "all.dns.mullvad.net" },
    "Quad9": { doh: "https://dns.quad9.net/dns-query", fallback: "9.9.9.9", dot: "dns.quad9.net" },
    "Quad9 ECS": { doh: "https://dns11.quad9.net/dns-query", fallback: "9.9.9.11", dot: "dns11.quad9.net" },
    "AdGuard Default": { doh: "https://dns.adguard-dns.com/dns-query", fallback: "94.140.14.14", dot: "dns.adguard-dns.com" },
    "AdGuard Family": { doh: "https://family.adguard-dns.com/dns-query", fallback: "94.140.14.15", dot: "family.adguard-dns.com" },
    "AdGuard Unfiltered": { doh: "https://unfiltered.adguard-dns.com/dns-query", fallback: "94.140.14.140", dot: "unfiltered.adguard-dns.com" },
    "Google Public DNS": { doh: "https://dns.google/dns-query", fallback: "8.8.8.8", dot: "dns.google" },
    "Control D Unfiltered": { doh: "https://freedns.controld.com/p0", fallback: "76.76.2.0", dot: "p0.freedns.controld.com" },
    "Control D Malware": { doh: "https://freedns.controld.com/malware", fallback: "76.76.2.1", dot: "p1.freedns.controld.com" },
    "OpenDNS Home": { doh: "https://doh.opendns.com/dns-query", fallback: "208.67.222.222", dot: "dns.opendns.com" },
    "OpenDNS FamilyShield": { doh: "https://doh.familyshield.opendns.com/dns-query", fallback: "208.67.222.123", dot: "familyshield.opendns.com" }
};

const BUILT_IN_DOH_URLS = new Set(Object.values(DNS_PROVIDERS).map(p => p.doh));
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface DnsCacheEntry {
    hostname: string;
    ip: string;
    expiresAt: number;
}

export interface DnsDiagnosticLog {
    timestamp: number;
    level: "info" | "success" | "warn" | "error";
    message: string;
}

class DnsResolverEngine {
    private selectedProviderName: string = "Cloudflare 1.1.1.1";
    private customEndpoints: Record<string, DnsProviderConfig> = {};
    private latencies: Record<string, number> = {};
    private cache = new Map<string, DnsCacheEntry>();
    private cacheMaxCapacity = 256;
    private ttlMinutes = 15;
    private cacheHits = 0;
    private cacheMisses = 0;
    private diagnosticLogs: DnsDiagnosticLog[] = [];
    private isDiagnosticRunning = false;
    private abortDiagnosticController: AbortController | null = null;
    private isInitialized = false;
    private dnsEnabled = true;
    private appliedDns = false;
    private lastApplyError: string | null = null;

    private applySafely(): void {
        void this.applyToElectronSession().catch(() => { });
    }

    public init() {
        if (this.isInitialized) return;
        this.isInitialized = true;
        this.loadSettings();
        this.addLog("info", `Encrypted DNS Resolver initialized. Opt-in: ${this.dnsEnabled ? "enabled" : "disabled"} (provider: ${this.selectedProviderName}).`);

        if (app.isReady()) {
            this.applySafely();
        } else {
            app.whenReady().then(() => this.applySafely());
        }
    }

    private async verifyProvider(config: DnsProviderConfig): Promise<string | null> {
        const settle = <T>(promise: Promise<T>): Promise<T> => new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`Verification timed out after ${VERIFY_TIMEOUT_MS}ms.`)), VERIFY_TIMEOUT_MS + 1000);
            promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
        });

        try {
            const address = await settle(this.queryDoH(config.doh, VERIFY_HOSTNAME, VERIFY_TIMEOUT_MS));
            if (address) return null;
            return `The encrypted DNS provider (${config.doh}) did not return an address for ${VERIFY_HOSTNAME}.`;
        } catch (e: any) {
            return `Could not reach the encrypted DNS provider (${config.doh}): ${e?.message || e}`;
        }
    }

    public async applyToElectronSession(): Promise<boolean> {
        this.appliedDns = false;

        if (!this.dnsEnabled) {
            this.lastApplyError = null;
            return false;
        }

        if (typeof app.configureHostResolver !== "function") {
            this.lastApplyError = "This Electron build does not support app.configureHostResolver.";
            this.addLog("warn", this.lastApplyError);
            return false;
        }

        const providers = this.getAllProviders();
        const primary = providers[this.selectedProviderName] || DNS_PROVIDERS["Cloudflare 1.1.1.1"];

        const verificationError = await this.verifyProvider(primary);
        if (verificationError) {
            this.lastApplyError = verificationError;
            this.addLog("error", `${verificationError} Keeping the system resolver.`);
            console.error("[Privacy] Encrypted DNS was not applied:", verificationError);
            return false;
        }

        try {
            app.configureHostResolver({
                enableBuiltInResolver: true,
                secureDnsMode: "automatic",
                secureDnsServers: [primary.doh]
            });
            this.lastApplyError = null;
            this.appliedDns = true;
            this.addLog("info", `Applied Encrypted DNS (DoH) to Electron session in AUTOMATIC mode: ${primary.doh}`);
            return true;
        } catch (e: any) {
            const message = e?.message || String(e);
            this.lastApplyError = `Failed to apply encrypted DNS: ${message}`;
            this.addLog("error", `Failed to apply DNS configuration to Electron session: ${message}`);
            console.error("[Privacy] Failed to apply DNS configuration to Electron session", e);
            return false;
        }
    }

    private loadSettings() {
        try {
            if (existsSync(PRIVACY_SETTINGS_FILE)) {
                const data = JSON.parse(readFileSync(PRIVACY_SETTINGS_FILE, "utf-8"));
                if (typeof data.selectedProviderName === "string" && !FORBIDDEN_KEYS.has(data.selectedProviderName)) {
                    this.selectedProviderName = data.selectedProviderName;
                }
                if (data.customEndpoints && typeof data.customEndpoints === "object") {
                    const clean: Record<string, DnsProviderConfig> = {};
                    for (const [k, v] of Object.entries(data.customEndpoints as Record<string, any>)) {
                        if (FORBIDDEN_KEYS.has(k) || !v || typeof v.doh !== "string") continue;
                        try {
                            const parsed = new URL(v.doh);
                            if (parsed.protocol !== "https:") continue;
                            clean[k] = {
                                doh: parsed.toString(),
                                fallback: typeof v.fallback === "string" && v.fallback ? v.fallback : "1.1.1.1",
                                ...(typeof v.dot === "string" ? { dot: v.dot } : {})
                            };
                        } catch { }
                    }
                    this.customEndpoints = clean;
                }
                if (typeof data.dnsEnabled === "boolean") {
                    this.dnsEnabled = data.dnsEnabled;
                }
            }
        } catch (e) {
            console.error("[Privacy] Failed to load DNS settings", e);
        }
    }

    private saveSettings() {
        try {
            mkdirSync(SETTINGS_DIR, { recursive: true });
            let existingData: any = {};
            if (existsSync(PRIVACY_SETTINGS_FILE)) {
                try {
                    existingData = JSON.parse(readFileSync(PRIVACY_SETTINGS_FILE, "utf-8"));
                } catch { }
            }
            const data = {
                ...existingData,
                selectedProviderName: this.selectedProviderName,
                customEndpoints: this.customEndpoints,
                dnsEnabled: this.dnsEnabled
            };
            writeFileSync(PRIVACY_SETTINGS_FILE, JSON.stringify(data, null, 4));
        } catch (e) {
            console.error("[Privacy] Failed to save DNS settings", e);
        }
    }

    public isEnabled(): boolean {
        return this.dnsEnabled;
    }

    /** Whether encrypted DNS is actually in effect (verified + applied). */
    public isApplied(): boolean {
        return this.appliedDns;
    }

    /** Why encrypted DNS could not be applied, if it could not. */
    public getLastError(): string | null {
        return this.lastApplyError;
    }

    public async setEnabled(enabled: boolean): Promise<boolean> {
        if (!enabled) {
            this.dnsEnabled = false;
            this.appliedDns = false;
            this.lastApplyError = null;
            this.saveSettings();
            this.disableElectronSession();
            this.addLog("info", "Encrypted DNS disabled by the user; the app is using the system resolver.");
            return false;
        }

        this.dnsEnabled = true;
        const applied = await this.applyToElectronSession();
        if (!applied) {
            this.dnsEnabled = false;
            this.addLog("error", "Encrypted DNS was left disabled because the selected provider could not be verified.");
        }
        this.saveSettings();
        return applied;
    }

    private disableElectronSession() {
        try {
            if (typeof app.configureHostResolver === "function") {
                app.configureHostResolver({ enableBuiltInResolver: true });
                this.addLog("info", "Encrypted DNS disabled; the app is using the system resolver.");
            } else {
                this.addLog("warn", "app.configureHostResolver is not supported in this Electron environment.");
            }
        } catch (e: any) {
            console.error("[Privacy] Failed to disable DNS configuration on Electron session", e);
            this.addLog("error", `Failed to disable DNS configuration on Electron session: ${e?.message || e}`);
        }
    }

    public getAllProviders(): Record<string, DnsProviderConfig> {
        return { ...DNS_PROVIDERS, ...this.customEndpoints };
    }

    public getSelectedProviderName(): string {
        return this.selectedProviderName;
    }

    public async setSelectedProvider(name: string): Promise<boolean> {
        const providers = this.getAllProviders();
        if (typeof name !== "string" || FORBIDDEN_KEYS.has(name) || !Object.hasOwn(providers, name)) return false;

        this.selectedProviderName = name;
        this.saveSettings();
        this.addLog("info", `DNS Provider switched to: ${name}`);
        return this.dnsEnabled ? await this.applyToElectronSession() : false;
    }

    public async addCustomEndpoint(name: string, doh: string, fallback: string): Promise<boolean> {
        const trimmedName = typeof name === "string" ? name.trim() : "";
        if (!trimmedName || FORBIDDEN_KEYS.has(trimmedName) || typeof doh !== "string" || !doh.trim()) return false;

        let validatedUrl: URL;
        try {
            validatedUrl = await assertSafeUrl(doh.trim());
        } catch (e: any) {
            this.addLog("error", `Rejected unsafe custom DoH URL (${doh}): ${e?.message || e}`);
            return false;
        }

        const normalizedDoh = validatedUrl.toString();
        this.customEndpoints[trimmedName] = { doh: normalizedDoh, fallback: fallback || "1.1.1.1" };
        this.selectedProviderName = trimmedName;
        this.saveSettings();
        this.addLog("success", `Custom DNS endpoint added & selected: ${trimmedName} (${normalizedDoh})`);
        return this.dnsEnabled ? await this.applyToElectronSession() : false;
    }

    public getLatencies(): Record<string, number> {
        return { ...this.latencies };
    }

    public async pingAllLatencies(): Promise<Record<string, number>> {
        const providers = this.getAllProviders();
        const entries = Object.entries(providers);

        await Promise.all(
            entries.map(async ([name, config]) => {
                const rtt = await this.pingEndpoint(config.doh);
                if (rtt >= 0) {
                    this.latencies[name] = rtt;
                } else {
                    this.latencies[name] = -1;
                }
            })
        );

        return this.getLatencies();
    }

    private async pingEndpoint(dohUrl: string): Promise<number> {
        const start = Date.now();
        try {
            const targetUrl = BUILT_IN_DOH_URLS.has(dohUrl) ? dohUrl : (await assertSafeUrl(dohUrl)).toString();
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 1500);

            const res = await net.fetch(targetUrl, {
                method: "HEAD",
                signal: controller.signal
            }).catch(() => null);

            clearTimeout(timeoutId);
            if (res) {
                return Date.now() - start;
            }
        } catch {
        }
        return -1;
    }

    public async resolveHostname(hostname: string): Promise<string | null> {
        const now = Date.now();
        const cached = this.cache.get(hostname);
        if (cached && cached.expiresAt > now) {
            this.cacheHits++;
            this.cache.delete(hostname);
            this.cache.set(hostname, cached);
            return cached.ip;
        }

        this.cacheMisses++;

        const providers = this.getAllProviders();
        const primary = providers[this.selectedProviderName] || DNS_PROVIDERS["Cloudflare 1.1.1.1"];

        let resolvedIp: string | null = null;
        try {
            resolvedIp = await this.queryDoH(primary.doh, hostname, 1500);
        } catch {
            this.addLog("warn", `Primary DNS timeout/error for ${hostname}. Triggering secondary failover...`);
        }

        if (!resolvedIp) {
            const secondary = DNS_PROVIDERS["Cloudflare 1.1.1.1"];
            if (primary.doh !== secondary.doh) {
                try {
                    resolvedIp = await this.queryDoH(secondary.doh, hostname, 1500);
                    this.addLog("info", `Secondary DNS failover succeeded for ${hostname}: ${resolvedIp}`);
                } catch {
                    this.addLog("warn", `Secondary DNS query failed for ${hostname}.`);
                }
            }
        }

        if (!resolvedIp) {
            this.addLog("warn", `Could not resolve ${hostname} over encrypted DNS; leaving it unresolved.`);
            return null;
        }

        this.addToCache(hostname, resolvedIp);
        return resolvedIp;
    }

    private async queryDoH(dohUrl: string, hostname: string, timeoutMs: number): Promise<string | null> {
        const parsedUrl = BUILT_IN_DOH_URLS.has(dohUrl) ? new URL(dohUrl) : await assertSafeUrl(dohUrl);
        parsedUrl.searchParams.set("name", hostname);
        parsedUrl.searchParams.set("type", "A");
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

        try {
            const res = await net.fetch(parsedUrl.toString(), {
                headers: { "Accept": "application/dns-json" },
                signal: controller.signal
            });

            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json() as { Answer?: Array<{ data: string; }>; };

            if (data.Answer && data.Answer.length > 0) {
                const ipRecord = data.Answer.find(a => /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a.data));
                if (ipRecord) return ipRecord.data;
            }
            return null;
        } finally {
            clearTimeout(timeoutId);
        }
    }

    private buildDnsQuery(hostname: string): Buffer {
        const id = Math.floor(Math.random() * 0xffff);
        const header = Buffer.alloc(12);
        header.writeUInt16BE(id, 0);
        header.writeUInt16BE(0x0100, 2);
        header.writeUInt16BE(1, 4);

        const labels = hostname.split(".").filter(Boolean);
        const qnameParts: Buffer[] = [];
        for (const label of labels) {
            const len = Buffer.byteLength(label, "ascii");
            const buf = Buffer.alloc(1 + len);
            buf.writeUInt8(len, 0);
            buf.write(label, 1, "ascii");
            qnameParts.push(buf);
        }
        qnameParts.push(Buffer.from([0]));

        const qtypeClass = Buffer.alloc(4);
        qtypeClass.writeUInt16BE(1, 0);
        qtypeClass.writeUInt16BE(1, 2);

        return Buffer.concat([header, ...qnameParts, qtypeClass]);
    }

    private parseDnsAnswer(msg: Buffer): string | null {
        if (msg.length < 12) return null;
        const qdcount = msg.readUInt16BE(4);
        const ancount = msg.readUInt16BE(6);
        if (ancount === 0) return null;

        let offset = 12;
        for (let q = 0; q < qdcount; q++) {
            while (offset < msg.length) {
                const len = msg.readUInt8(offset);
                if (len === 0) { offset += 1; break; }
                if ((len & 0xc0) === 0xc0) { offset += 2; break; }
                offset += 1 + len;
            }
            offset += 4;
        }

        for (let a = 0; a < ancount; a++) {
            if (offset >= msg.length) break;
            if ((msg.readUInt8(offset) & 0xc0) === 0xc0) {
                offset += 2;
            } else {
                while (offset < msg.length) {
                    const len = msg.readUInt8(offset);
                    if (len === 0) { offset += 1; break; }
                    offset += 1 + len;
                }
            }
            if (offset + 10 > msg.length) break;
            const type = msg.readUInt16BE(offset);
            const rdlength = msg.readUInt16BE(offset + 8);
            offset += 10;
            if (type === 1 && rdlength === 4 && offset + 4 <= msg.length) {
                return `${msg.readUInt8(offset)}.${msg.readUInt8(offset + 1)}.${msg.readUInt8(offset + 2)}.${msg.readUInt8(offset + 3)}`;
            }
            offset += rdlength;
        }
        return null;
    }

    private queryDoT(dotHost: string, serverIp: string, hostname: string, timeoutMs: number): Promise<string | null> {
        return new Promise((resolve, reject) => {
            const query = this.buildDnsQuery(hostname);
            const framed = Buffer.alloc(2 + query.length);
            framed.writeUInt16BE(query.length, 0);
            query.copy(framed, 2);

            const socket = tlsConnect({
                host: serverIp,
                port: 853,
                servername: dotHost,
                minVersion: "TLSv1.2"
            });

            let settled = false;
            let responseBuf = Buffer.alloc(0);
            let expectedLen = -1;

            const cleanup = () => {
                clearTimeout(timer);
                socket.removeAllListeners();
                socket.destroy();
            };
            const finish = (ip: string | null) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(ip);
            };
            const fail = (err: Error) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(err);
            };

            const timer = setTimeout(() => fail(new Error(`DoT timeout after ${timeoutMs}ms`)), timeoutMs);

            socket.on("secureConnect", () => {
                if (!socket.authorized) {
                    fail(new Error(`DoT TLS cert not authorized: ${socket.authorizationError}`));
                    return;
                }
                socket.write(framed);
            });

            socket.on("data", (chunk: Buffer) => {
                responseBuf = Buffer.concat([responseBuf, chunk]);
                if (expectedLen < 0 && responseBuf.length >= 2) {
                    expectedLen = responseBuf.readUInt16BE(0);
                }
                if (expectedLen >= 0 && responseBuf.length >= expectedLen + 2) {
                    const dnsMsg = responseBuf.subarray(2, 2 + expectedLen);
                    finish(this.parseDnsAnswer(dnsMsg));
                }
            });

            socket.on("error", err => fail(err instanceof Error ? err : new Error(String(err))));
            socket.on("end", () => {
                if (!settled) fail(new Error("DoT connection closed before a full response"));
            });
        });
    }

    private addToCache(hostname: string, ip: string) {
        if (this.cache.size >= this.cacheMaxCapacity) {
            const oldestKey = this.cache.keys().next().value;
            if (oldestKey) this.cache.delete(oldestKey);
        }
        const expiresAt = Date.now() + this.ttlMinutes * 60 * 1000;
        this.cache.set(hostname, { hostname, ip, expiresAt });
    }

    public getCacheStats() {
        return {
            size: this.cache.size,
            maxCapacity: this.cacheMaxCapacity,
            ttlMinutes: this.ttlMinutes,
            hits: this.cacheHits,
            misses: this.cacheMisses
        };
    }

    public setTtlMinutes(minutes: number) {
        if (minutes >= 1 && minutes <= 60) {
            this.ttlMinutes = minutes;
            this.addLog("info", `DNS Cache TTL set to ${minutes} minutes`);
        }
    }

    public clearCache() {
        this.cache.clear();
        this.cacheHits = 0;
        this.cacheMisses = 0;
        this.addLog("success", "DNS LRU Cache cleared successfully");
    }

    public getDiagnosticLogs(): DnsDiagnosticLog[] {
        return [...this.diagnosticLogs];
    }

    public addLog(level: "info" | "success" | "warn" | "error", message: string) {
        this.diagnosticLogs.push({
            timestamp: Date.now(),
            level,
            message
        });
        if (this.diagnosticLogs.length > 100) {
            this.diagnosticLogs.shift();
        }
    }

    public stopDiagnostic() {
        if (this.abortDiagnosticController) {
            this.abortDiagnosticController.abort();
            this.abortDiagnosticController = null;
        }
        this.isDiagnosticRunning = false;
        this.addLog("info", "Diagnostic execution stopped by user.");
    }

    public async runDiagnostic(mode: "doh" | "dot" | "auto") {
        if (this.isDiagnosticRunning) {
            this.stopDiagnostic();
        }

        this.isDiagnosticRunning = true;
        this.abortDiagnosticController = new AbortController();
        const { signal } = this.abortDiagnosticController;

        this.addLog("info", `Starting Diagnostic Test [Mode: ${mode.toUpperCase()}]...`);

        const provider = this.getAllProviders()[this.selectedProviderName] || DNS_PROVIDERS["Cloudflare 1.1.1.1"];

        try {
            if (mode === "doh" || mode === "auto") {
                if (signal.aborted) return;
                this.addLog("info", `Testing DoH endpoint: ${provider.doh}`);
                const latency = await this.pingEndpoint(provider.doh);
                if (signal.aborted) return;

                if (latency >= 0) {
                    this.addLog("success", `DoH endpoint reachable in ${latency}ms`);
                    this.addLog("info", "Resolving test target \"discord.com\" over DoH...");
                    const dohIp = await this.queryDoH(provider.doh, "discord.com", 1500).catch(() => null);
                    if (signal.aborted) return;
                    if (dohIp) {
                        this.addLog("success", `DoH resolution complete. "discord.com" -> ${dohIp}`);
                    } else {
                        this.addLog("warn", "DoH endpoint reachable but returned no A record for the test target.");
                    }
                } else {
                    this.addLog("error", "DoH endpoint failed to respond within 1500ms.");
                }
            }

            if (signal.aborted) return;

            if (mode === "dot" || mode === "auto") {
                if (!provider.dot) {
                    this.addLog("warn", `Provider "${this.selectedProviderName}" has no DoT (port 853) endpoint configured; skipping DoT test.`);
                } else {
                    this.addLog("info", `Testing DoT endpoint: ${provider.dot}:853 (via ${provider.fallback})`);
                    try {
                        const start = Date.now();
                        const dotIp = await this.queryDoT(provider.dot, provider.fallback, "discord.com", 2000);
                        if (signal.aborted) return;
                        const rtt = Date.now() - start;
                        if (dotIp) {
                            this.addLog("success", `DoT endpoint reachable in ${rtt}ms. "discord.com" -> ${dotIp}`);
                        } else {
                            this.addLog("warn", `DoT handshake succeeded in ${rtt}ms but returned no A record for the test target.`);
                        }
                    } catch (dotErr: any) {
                        if (!signal.aborted) {
                            this.addLog("error", `DoT test failed: ${dotErr?.message || dotErr}`);
                        }
                    }
                }
            }

            if (signal.aborted) return;

            const testIp = await this.resolveHostname("discord.com");
            if (signal.aborted) return;
            if (testIp) {
                this.addLog("info", `Resolver cache target "discord.com" -> ${testIp}`);
            } else {
                this.addLog("warn", "Resolver could not resolve the cache test target \"discord.com\".");
            }
            this.addLog("info", `DNS cache status: ${this.cache.size}/${this.cacheMaxCapacity} entries stored`);
            this.addLog("success", `Diagnostic run [${mode.toUpperCase()}] completed.`);
        } catch (err: any) {
            if (!signal.aborted) {
                this.addLog("error", `Diagnostic failed: ${err?.message || err}`);
            }
        } finally {
            this.isDiagnosticRunning = false;
            this.abortDiagnosticController = null;
        }
    }
}

export const dnsResolver = new DnsResolverEngine();
