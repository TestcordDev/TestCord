/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { execFileSync, spawn } from "child_process";
import { createHash, randomUUID } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { StringDecoder } from "string_decoder";
import { gunzipSync } from "zlib";

import { createOperationId } from "./plugin-log";
import { normalizeProtonUsername, type ProtonSessionStorage,protonUsernamesMatch, safeDiagnosticDetail } from "./vpn-types";

export type ProtonLoginErrorCode =
    | "INVALID_CREDENTIALS"
    | "TWO_FACTOR_REQUIRED"
    | "TWO_FACTOR_INVALID"
    | "CAPTCHA_REQUIRED"
    | "CAPTCHA_INVALID"
    | "CAPTCHA_CANCELLED"
    | "CANCELLED"
    | "NETWORK_ERROR"
    | "TIMEOUT"
    | "MISSING_EXECUTABLE"
    | "SESSION_PERSISTENCE"
    | "HELPER_ERROR"
    | "CONFIGURATION_ERROR"
    | "APP_VERSION_UNSUPPORTED"
    | "UNKNOWN";

export type ProtonSessionCheckCode = "INVALID_SESSION" | "NETWORK_ERROR" | "TIMEOUT" | "MISSING_EXECUTABLE" | "SESSION_PERSISTENCE" | "APP_VERSION_UNSUPPORTED" | "UNKNOWN";

export interface ProtonSessionCheckResult {
    valid: boolean;
    username?: string;
    expiresIn?: string;
    code?: ProtonSessionCheckCode;
    error?: string;
}

export interface ProtonLoginResult {
    success: boolean;
    username?: string;
    code?: ProtonLoginErrorCode;
    message?: string;
    error?: string;
    retryable?: boolean;
    captchaUrl?: string;
    /** `false` quando a máquina não guarda a sessão: ela vale só nesta execução. */
    persisted?: boolean;
}

export type ProtonPlanStatus = "free" | "premium" | "unknown";

export interface ProtonPlanResult {
    success: boolean;
    status: ProtonPlanStatus;
    maxTier?: number;
    planName?: string;
    planTitle?: string;
    checkedAt?: string;
    error?: string;
}

export interface ProtonOptimizationProgress {
    phase: "ping" | "catalog" | "preparing" | "testing" | "finalizing" | "completed" | "failed" | "cancelled";
    total: number;
    tested: number;
    succeeded: number;
    server?: string;
    /** Metadados públicos da rota catalogada (fase `catalog`). */
    country?: string;
    city?: string;
    tier?: string;
    load?: number;
    score?: number;
    downloadMbps?: number;
    uploadMbps?: number;
    pingMs?: number;
    status?: "testing" | "success" | "failed";
}

export interface ProtonOptimizationResult {
    success: boolean;
    server?: string;
    country?: string;
    city?: string;
    tier?: string;
    load?: number;
    score?: number;
    pingMs?: number;
    downloadMbps?: number;
    uploadMbps?: number;
    speedTested?: number;
    speedSucceeded?: number;
    endpoint?: string;
    confFile?: string;
    error?: string;
}

export interface RunConfgenOptions {
    args: string[];
    exePath?: string;
    stdin?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    onProgress?: (progress: ProtonOptimizationProgress) => void;
    log?: (level: "info" | "warn" | "error", message: string, data?: Record<string, unknown>) => void;
    runtimeDirectory?: string;
}

export interface ConfgenResult {
    code: number | null;
    stdout: string;
    stderr: string;
    json?: Record<string, unknown>;
}

// Países fora da escolha automática. Cerca de 1 min depois de ligado, o túnel passa a limitar o
// pacote interno a 1000 B. Nas rotas gratuitas do México isso chega como IP fragmentado, e até a
// 3.8.1 o WireSock gravava o checksum TCP calculado só sobre o primeiro fragmento: o Windows
// descartava o pacote e o anexo "carregava e sumia" (#373, #400). A 3.8.2.1 (WIRESOCK_VERSION em
// vpn-windows.ts) corrige o checksum (wiresock/WireSockUI#168), e rotas dos EUA também fragmentam
// (US-FREE#146 e #148 nos contadores do #408). Por isso o México voltou à escolha automática: a
// exclusão só vale com a opção protonExcludeFreeMexico ligada (protonAvoidFreeMexico aqui dentro).
// Rota paga e Linux ficam como estão, e pedir México explicitamente continua valendo.
/**
 * Sem país e com auto-ping desligado o helper não tem como escolher a rota e devolvia o erro
 * cru "countries flag is required" (#398). Sem país, a escolha automática é o único caminho
 * que funciona, então o -auto-ping vai assim mesmo; com país, a preferência é respeitada.
 */
export function protonNeedsAutoPing(options: { autoPing?: boolean; country?: string; }): boolean {
    return options.autoPing !== false || !options.country?.trim();
}

export function automaticExcludedCountries(
    options: { country?: string; freeOnly?: boolean; avoidFreeMexico?: boolean; },
    platform: NodeJS.Platform = process.platform,
): string {
    if (platform !== "win32" || options.freeOnly === false || options.avoidFreeMexico !== true) return "BR";
    const requested = (options.country ?? "").split(",").map(item => item.trim().toUpperCase());
    return requested.includes("MX") ? "BR" : "BR,MX";
}

export const MEASUREMENT_CRITERION_VERSION = 6;
const MAX_STDOUT_BYTES = 512 * 1024;
const MAX_STDERR_BYTES = 512 * 1024;
const MAX_PROTON_USERNAME_LENGTH = 320;
const GENERIC_PLAN_ERROR = "Não foi possível confirmar o plano Proton.";
const ACCOUNT_MISMATCH_ERROR = "A resposta do Proton não corresponde ao usuário solicitado.";
const LOGIN_CANCELLED_ERROR = "O login Proton foi cancelado.";
const HELPER_ERROR_MESSAGE = "O componente ProtonVPN falhou antes de concluir o login. Reinicie o Discord e tente novamente.";
const MISSING_EXECUTABLE_MESSAGE = "O componente ProtonVPN não foi encontrado nesta instalação.";
// A Proton recusa o identificador de cliente desatualizado (HTTP 422, código 5003). O helper novo
// responde APP_VERSION_UNSUPPORTED; o antigo só o texto "authentication failed with code: 5003".
// Não é senha nem sessão: só atualizar o GoLiveBypass resolve.
const APP_VERSION_UNSUPPORTED_MESSAGE = "A Proton deixou de aceitar esta versão do GoLiveBypass. Atualize o GoLiveBypass para continuar.";
const APP_VERSION_UNSUPPORTED_RE = /app_version_unsupported|with code: 50(01|03|05)\b|no longer (supported|accepts)/i;
const INVALID_CATALOG_ERROR = "O catálogo de rotas ProtonVPN retornou dados inválidos.";
const EMPTY_CATALOG_ERROR = "Nenhuma rota ProtonVPN está disponível para esta conta.";
const MANUAL_ROUTE_FAILURE_ERROR = "Não foi possível validar a rota ProtonVPN selecionada.";
/** Acima disso a medição não prova que a rota responde: vale como sem ping. */
const MAX_VALID_PING_MS = 999;
const MAX_ROUTE_TEXT_LENGTH = 200;
const SESSION_TEMP_FILE_RE = /^\.protonvpn-session-[A-Za-z0-9]+\.tmp(?:\.lock)?$/;

export type EmbeddedLinuxAssetName = "proton-confgen" | "netns-launcher";

const EMBEDDED_LINUX_ASSET_SHA256: Record<EmbeddedLinuxAssetName, string> = {
    "proton-confgen": "43c35253931d540827a7601aa6fac6c1301ec242a72c827066d81e06005b91ec",
    "netns-launcher": "df2d1496a59de778e5dda7fbf6be9f2c80ae9fe15cf03cd8e2485466e526e8c3",
};

function readEmbeddedLinuxAssetGzip(name: EmbeddedLinuxAssetName): Buffer {
    const fileName = `${name}.gz`;
    const candidates = [
        path.join(__dirname, "assets", "golive", fileName),
        path.join(__dirname, "assets", fileName),
    ];
    for (const candidate of candidates) {
        try {
            return fs.readFileSync(candidate);
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
        }
    }
    throw new Error(`asset Linux ${name} n\u00e3o encontrado em ${candidates.join(", ")}`);
}

const materializedEmbeddedLinuxAssets = new Map<string, string>();

function isUsableEmbeddedLinuxExecutable(filePath: string, sha256: string): boolean {
    try {
        const stat = fs.lstatSync(filePath);
        if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o022) !== 0) return false;
        fs.accessSync(filePath, fs.constants.X_OK);
        const digest = createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
        return digest === sha256;
    } catch {
        return false;
    }
}
export function embeddedLinuxAssetSha256(name: EmbeddedLinuxAssetName): string {
    return EMBEDDED_LINUX_ASSET_SHA256[name];
}

export function isValidEmbeddedLinuxAsset(name: EmbeddedLinuxAssetName, filePath: string): boolean {
    return isUsableEmbeddedLinuxExecutable(filePath, EMBEDDED_LINUX_ASSET_SHA256[name]);
}

function ensureEmbeddedLinuxRuntimeDirectory(directory: string): string {
    const resolved = path.resolve(directory);
    let current = resolved;
    const { root } = path.parse(current);
    while (current !== root) {
        try {
            if (fs.lstatSync(current).isSymbolicLink()) throw new Error("diretório de runtime do plugin contém link simbólico");
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        current = path.dirname(current);
    }
    fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(resolved);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("diretório de runtime do plugin inválido");
    fs.chmodSync(resolved, 0o700);
    return resolved;
}

export function materializeEmbeddedLinuxAsset(name: EmbeddedLinuxAssetName, directory: string): string {
    if (process.platform !== "linux" || process.arch !== "x64") throw new Error("asset Linux solicitado fora do Linux x64");
    const assetSha256 = EMBEDDED_LINUX_ASSET_SHA256[name];
    const targetDirectory = ensureEmbeddedLinuxRuntimeDirectory(directory);
    const cacheKey = `${targetDirectory}/${name}`;
    const cached = materializedEmbeddedLinuxAssets.get(cacheKey);
    if (cached && isUsableEmbeddedLinuxExecutable(cached, assetSha256)) return cached;

    const target = path.join(targetDirectory, `.golive-runtime-${name}-${assetSha256.slice(0, 16)}`);
    if (isUsableEmbeddedLinuxExecutable(target, assetSha256)) {
        materializedEmbeddedLinuxAssets.set(cacheKey, target);
        return target;
    }

    const payload = gunzipSync(readEmbeddedLinuxAssetGzip(name));
    const digest = createHash("sha256").update(payload).digest("hex");
    if (digest !== assetSha256) throw new Error(`asset Linux ${name} falhou na verificação de integridade`);

    const staging = path.join(targetDirectory, `.golive-runtime-${name}-${randomUUID()}.tmp`);
    let fd: number | undefined;
    try {
        fd = fs.openSync(staging, "wx", 0o700);
        fs.writeFileSync(fd, payload);
        try { fs.fsyncSync(fd); } catch {}
        fs.closeSync(fd);
        fd = undefined;
        fs.chmodSync(staging, 0o700);
        try {
            fs.renameSync(staging, target);
        } catch (error) {
            if (isUsableEmbeddedLinuxExecutable(target, assetSha256)) return target;
            throw error;
        }
        if (!isUsableEmbeddedLinuxExecutable(target, assetSha256)) throw new Error(`asset Linux ${name} não ficou executável`);
        materializedEmbeddedLinuxAssets.set(cacheKey, target);
        return target;
    } finally {
        if (fd !== undefined) {
            try { fs.closeSync(fd); } catch {}
        }
        try { fs.rmSync(staging, { force: true }); } catch {}
    }
}

function logError(error: unknown): string {
    return safeDiagnosticDetail(error, 500);
}

function abortError(): Error {
    const error = new Error("Operação Proton cancelada.");
    error.name = "AbortError";
    return error;
}

const protonLoginQueues = new Map<string, Promise<void>>();
const protonLoginGenerations = new Map<string, number>();
const activeProtonLogins = new Map<string, AbortController>();

function dataDirKey(dataDir: string): string {
    const resolved = path.resolve(dataDir);
    try { return fs.realpathSync(resolved); } catch { return resolved; }
}

function cancelledLoginResult(): ProtonLoginResult {
    return { success: false, code: "CANCELLED", message: LOGIN_CANCELLED_ERROR, error: LOGIN_CANCELLED_ERROR, retryable: true };
}

function usernamesMatch(expected: string, actual: string): boolean {
    return protonUsernamesMatch(expected, actual);
}

async function withProtonLoginLock<T>(dataDir: string, operation: () => Promise<T>): Promise<T> {
    const key = dataDirKey(dataDir);
    const previous = protonLoginQueues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const queued = previous.catch(() => undefined).then(() => gate);
    protonLoginQueues.set(key, queued);
    await previous.catch(() => undefined);
    try {
        return await operation();
    } finally {
        release();
        if (protonLoginQueues.get(key) === queued) protonLoginQueues.delete(key);
    }
}

function candidatePaths(): string[] {
    const isWindows = process.platform === "win32";
    const isLinux = process.platform === "linux";
    if (isLinux && process.arch !== "x64") {
        return [];
    }
    if (!isWindows && !isLinux) {
        return [];
    }
    const exeName = isWindows ? "proton-confgen.exe" : "proton-confgen";
    const archSubdir = isWindows ? "win32-x64" : "linux-x64";
    const candidates = [
        process.env.GOLIVE_PLUGIN_PROTON_CONFGEN,
        process.resourcesPath ? path.join(process.resourcesPath, "extra", "proton-confgen", exeName) : undefined,
        path.join(__dirname, "bin", archSubdir, exeName),
        path.join(__dirname, "goLiveBypass", "bin", archSubdir, exeName),
        path.resolve(__dirname, "../../src/testcordplugins/GoLiveBypass/bin", archSubdir, exeName),
        path.resolve(__dirname, "../src/testcordplugins/GoLiveBypass/bin", archSubdir, exeName),
        path.resolve(process.cwd(), "goLiveBypass/bin", archSubdir, exeName),
        path.resolve(process.cwd(), "src/testcordplugins/GoLiveBypass/bin", archSubdir, exeName),
        path.resolve(process.cwd(), "../tools/proton-confgen/build", exeName),
    ].filter((value): value is string => typeof value === "string" && value.length > 0);
    return [...new Set(candidates.map(value => path.resolve(value)))];
}

function isUsableConfgenExecutable(candidate: string): boolean {
    try {
        let current = path.resolve(candidate);
        const { root } = path.parse(current);
        while (current !== root) {
            const info = fs.lstatSync(current);
            if (info.isSymbolicLink()) return false;
            current = path.dirname(current);
        }
        const stat = fs.lstatSync(candidate);
        if (!stat.isFile() || stat.size <= 0) return false;
        if (process.platform !== "win32") {
            if ((stat.mode & 0o022) !== 0) return false;
            fs.accessSync(candidate, fs.constants.X_OK);
        }
        return true;
    } catch { return false; }
}

export function findProtonConfgenExe(runtimeDirectory?: string): string {
    const found = candidatePaths().find(isUsableConfgenExecutable);
    if (found) return found;
    if (process.platform === "linux" && process.arch === "x64" && runtimeDirectory) {
        try { return materializeEmbeddedLinuxAsset("proton-confgen", runtimeDirectory); } catch {}
    }
    throw new Error("O executável proton-confgen não foi encontrado no pacote do plugin.");
}

function validProgress(value: unknown): ProtonOptimizationProgress | null {
    if (value === null || typeof value !== "object") return null;
    const raw = value as Record<string, unknown>;
    const phases: Record<string, true> = {
        ping: true,
        catalog: true,
        preparing: true,
        testing: true,
        finalizing: true,
        completed: true,
        failed: true,
        cancelled: true,
    };
    if (typeof raw.phase !== "string" || !phases[raw.phase]) return null;
    const totalValue = Number(raw.total);
    const testedValue = Number(raw.tested);
    const succeededValue = Number(raw.succeeded);
    const total = Number.isFinite(totalValue) ? Math.max(0, Math.floor(totalValue)) : 0;
    const tested = Number.isFinite(testedValue) ? Math.max(0, Math.min(total, Math.floor(testedValue))) : 0;
    const succeeded = Number.isFinite(succeededValue) ? Math.max(0, Math.min(tested, Math.floor(succeededValue))) : 0;
    const result: ProtonOptimizationProgress = { phase: raw.phase as ProtonOptimizationProgress["phase"], total, tested, succeeded };
    if (typeof raw.server === "string" && raw.server.length > 0 && raw.server.length <= MAX_ROUTE_TEXT_LENGTH) result.server = raw.server;
    for (const key of ["country", "city", "tier"] as const) {
        const text = raw[key];
        if (typeof text === "string" && text.length > 0 && text.length <= MAX_ROUTE_TEXT_LENGTH) result[key] = text;
    }
    for (const key of ["load", "score"] as const) {
        const numeric = Number(raw[key]);
        if (Number.isFinite(numeric) && numeric >= 0) result[key] = numeric;
    }
    for (const key of ["downloadMbps", "uploadMbps", "pingMs"] as const) {
        const numeric = Number(raw[key]);
        if (Number.isFinite(numeric) && numeric > 0) result[key] = numeric;
    }
    if (raw.status === "testing" || raw.status === "success" || raw.status === "failed") result.status = raw.status;
    return result;
}

export function parseConfgenJson(stdout: string): Record<string, unknown> | undefined {
    for (const line of stdout.trim().split(/\r?\n/).reverse()) {
        const candidate = line.trim();
        if (!candidate.startsWith("{")) continue;
        try {
            const value = JSON.parse(candidate) as unknown;
            return value !== null && typeof value === "object" ? value as Record<string, unknown> : undefined;
        } catch {}
    }
    return undefined;
}

const MAX_SERVIDORES_NO_RESUMO = 15;

/**
 * Resume o progresso do helper para o log. Antes cada linha GOLIVE_PROGRESS virava uma linha de
 * log (uma por servidor do catalogo e por teste): duas buscas enchiam o ring do plugin e a ativacao
 * saia do relato. Agora o log recebe a troca de fase e, no fim, a contagem e os servidores
 * testados com o resultado de cada um. A tela continua recebendo todo o progresso.
 */
export function criarResumoDeProgresso() {
    let fase: string | null = null;
    let ultimo: ProtonOptimizationProgress | null = null;
    let eventos = 0;
    const testados = new Map<string, "ok" | "falhou" | "testando">();
    let ultimoSucesso = 0;
    return {
        /** Registra um progresso; devolve a fase quando ela mudou (para virar linha de log). */
        registrar(progress: ProtonOptimizationProgress): string | null {
            eventos++;
            const mudou = progress.phase !== fase;
            fase = progress.phase;
            if (progress.phase === "testing" && progress.server) {
                const resultado = progress.status === "success" || progress.succeeded > ultimoSucesso
                    ? "ok"
                    : progress.status === "failed" ? "falhou" : testados.get(progress.server) ?? "testando";
                testados.delete(progress.server);
                testados.set(progress.server, resultado);
            }
            ultimoSucesso = Math.max(ultimoSucesso, progress.succeeded);
            ultimo = progress;
            return mudou ? progress.phase : null;
        },
        resumo(): Record<string, unknown> {
            if (!ultimo) return {};
            const lista = [...testados.entries()];
            const servidores = lista.slice(-MAX_SERVIDORES_NO_RESUMO).map(([nome, r]) => `${nome}:${r}`).join(",");
            return {
                progresso_fase: ultimo.phase,
                progresso_eventos: eventos,
                total: ultimo.total,
                tested: ultimo.tested,
                succeeded: ultimo.succeeded,
                ...(servidores ? { servidores: lista.length > MAX_SERVIDORES_NO_RESUMO ? `…${servidores}` : servidores } : {}),
            };
        },
    };
}

/**
 * Servidor que o helper escolheu e a medição dele. Antes isso só aparecia nas amostras de
 * progresso; com elas fora do log, o fim da chamada carrega a escolha (é o que a GUI registra
 * em "servidor ótimo selecionado"). Só nome de servidor do catálogo e números.
 */
function escolhaDoHelper(json: Record<string, unknown> | undefined): Record<string, unknown> {
    if (!json || json.success !== true || typeof json.server !== "string" || !json.server.trim()) return {};
    return {
        server: json.server.trim().slice(0, 64),
        ...(finitePositive(json.pingMs) ? { ping_ms: json.pingMs } : {}),
        ...(finitePositive(json.downloadMbps) ? { download_mbps: json.downloadMbps } : {}),
        ...(finitePositive(json.uploadMbps) ? { upload_mbps: json.uploadMbps } : {}),
    };
}

export function runConfgen(options: RunConfgenOptions): Promise<ConfgenResult> {
    return new Promise((resolve, reject) => {
        if (options.signal?.aborted) { reject(abortError()); return; }
        let executable: string;
        try {
            executable = path.resolve(options.exePath || findProtonConfgenExe(options.runtimeDirectory));
            if (!isUsableConfgenExecutable(executable)) throw new Error("O executável proton-confgen não foi encontrado ou é inválido.");
        }
        catch (error) { reject(error); return; }

        const timeoutMs = options.timeoutMs ?? 25_000;
        const startedAt = Date.now();
        const attemptId = createOperationId("helper");
        options.log?.("info", "helper.started", { phase: "starting", timeout_ms: timeoutMs, attempt_id: attemptId, helper: path.basename(executable) });
        const child = spawn(executable, options.args, { windowsHide: true, env: { ...process.env } });
        let stdout = "";
        let stderr = "";
        let stderrBuffer = "";
        let settled = false;
        let aborted = false;
        let terminationError: Error | undefined;
        let killTimer: ReturnType<typeof setTimeout> | undefined;
        const stdoutDecoder = new StringDecoder("utf8");
        const stderrDecoder = new StringDecoder("utf8");
        const progresso = criarResumoDeProgresso();
        const emitProgress = (chunk: string) => {
            stderrBuffer = (stderrBuffer + chunk).slice(-MAX_STDERR_BYTES);
            const lines = stderrBuffer.split(/\r?\n/);
            stderrBuffer = lines.pop() || "";
            for (const line of lines) {
                const match = /^\s*GOLIVE_PROGRESS\s+(\{.*\})\s*$/.exec(line);
                if (!match || terminationError) continue;
                try {
                    const progress = validProgress(JSON.parse(match[1]));
                    if (progress) {
                        const novaFase = progresso.registrar(progress);
                        if (novaFase) {
                            options.log?.("info", "helper.phase", {
                                phase: novaFase,
                                attempt_id: attemptId,
                                total: progress.total,
                            });
                        }
                        options.onProgress?.(progress);
                    }
                } catch {}
            }
        };
        const finishReject = (error: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            clearTimeout(killTimer);
            options.signal?.removeEventListener("abort", abort);
            options.log?.("error", "helper.failed", {
                phase: "failed",
                duration_ms: Date.now() - startedAt,
                attempt_id: attemptId,
                stdout_bytes: Buffer.byteLength(stdout, "utf8"),
                stderr_bytes: Buffer.byteLength(stderr, "utf8"),
                aborted,
                error: safeDiagnosticDetail(error, 300),
                ...progresso.resumo(),
            });
            reject(error);
        };
        const kill = (error: Error) => {
            if (settled || terminationError) return;
            terminationError = error;
            try { child.kill(); } catch {}
            killTimer = setTimeout(() => { if (!settled) { try { child.kill("SIGKILL"); } catch {} } }, 1000);
            killTimer.unref?.();
        };
        const timer = setTimeout(() => kill(new Error(`Tempo limite excedido (${Math.round(timeoutMs / 1000)}s) ao executar proton-confgen.`)), timeoutMs);
        timer.unref?.();
        const abort = () => { aborted = true; kill(abortError()); };
        options.signal?.addEventListener("abort", abort, { once: true });

        child.stdout.on("data", (chunk: Buffer) => { stdout = (stdout + stdoutDecoder.write(chunk)).slice(-MAX_STDOUT_BYTES); });
        child.stderr.on("data", (chunk: Buffer) => {
            const text = stderrDecoder.write(chunk);
            stderr = (stderr + text).slice(-MAX_STDERR_BYTES);
            emitProgress(text);
        });
        child.once("error", error => { terminationError ??= error; });
        child.stdin.on("error", error => {
            if ((error as NodeJS.ErrnoException).code !== "EPIPE") terminationError ??= error;
        });
        if (options.stdin !== undefined) child.stdin.end(options.stdin, "utf8");
        else child.stdin.end();
        // The signal can be aborted after the initial check but before the
        // listener is attached. Re-checking closes that small race window.
        if (options.signal?.aborted) abort();
        child.once("close", code => {
            if (settled) return;
            const stdoutTail = stdoutDecoder.end();
            const stderrTail = stderrDecoder.end();
            stdout = (stdout + stdoutTail).slice(-MAX_STDOUT_BYTES);
            stderr = (stderr + stderrTail).slice(-MAX_STDERR_BYTES);
            if (stderrTail) emitProgress(`${stderrTail}\n`);
            clearTimeout(timer);
            clearTimeout(killTimer);
            options.signal?.removeEventListener("abort", abort);
            if (terminationError || aborted) {
                finishReject(terminationError || abortError());
                return;
            }
            settled = true;
            const parsedJson = parseConfgenJson(stdout);
            options.log?.("info", "helper.completed", {
                phase: "completed",
                attempt_id: attemptId,
                duration_ms: Date.now() - startedAt,
                exit_code: code,
                stdout_bytes: Buffer.byteLength(stdout, "utf8"),
                stderr_bytes: Buffer.byteLength(stderr, "utf8"),
                json: Boolean(parsedJson),
                ...progresso.resumo(),
                ...escolhaDoHelper(parsedJson),
            });
            resolve({ code, stdout, stderr, json: parsedJson });
        });
    });
}

export function classifyProtonError(error: unknown, stderr = "", stdout = ""): { code: ProtonLoginErrorCode; message: string; retryable: boolean } {
    const structured = classifyStructuredProtonCode(error);
    if (structured) return structured;
    const raw = `${error instanceof Error ? error.message : String(error)} ${stderr} ${stdout}`.toLowerCase();
    // Antes dos padrões genéricos: o texto do helper antigo começa com
    // "authentication failed" e não pode virar credencial nem erro desconhecido.
    if (APP_VERSION_UNSUPPORTED_RE.test(raw)) return { code: "APP_VERSION_UNSUPPORTED", message: APP_VERSION_UNSUPPORTED_MESSAGE, retryable: false };
    if (/captcha[_\s-]*(?:cancelled|canceled)|human verification.*cancel/.test(raw)) return { code: "CAPTCHA_CANCELLED", message: "A verificação Proton foi cancelada.", retryable: true };
    if (/captcha_invalid|captcha.*expired|human verification.*(invalid|expired)/.test(raw)) return { code: "CAPTCHA_INVALID", message: "A verificação de segurança expirou ou foi recusada.", retryable: true };
    if (/captcha_required|captcha verification required|human verification required|code 9001/.test(raw)) return { code: "CAPTCHA_REQUIRED", message: "O Proton solicitou uma verificação de segurança.", retryable: true };
    if (/\b9100\b/.test(raw)) return { code: "TWO_FACTOR_REQUIRED", message: "Esta conta exige autenticação em duas etapas.", retryable: false };
    const mentionsTwoFactor = /(?:\b2fa\b|two[\s_-]*factor|totp|verification code)/.test(raw);
    if (mentionsTwoFactor && /required|necessar|need(?:ed)?|exig/.test(raw)) return { code: "TWO_FACTOR_REQUIRED", message: "Esta conta exige autenticação em duas etapas.", retryable: false };
    if (mentionsTwoFactor) return { code: "TWO_FACTOR_INVALID", message: "O código 2FA está incorreto ou expirou.", retryable: false };
    if (/invalid credential|invalid password|wrong password|incorrect/.test(raw)) return { code: "INVALID_CREDENTIALS", message: "Usuário ou senha incorretos.", retryable: false };
    // O helper foi encontrado, mas o processo não chegou a concluir: spawn
    // recusado, tubo quebrado ou resposta ilegível é falha do componente,
    // nunca credencial. O executável ausente continua em MISSING_EXECUTABLE.
    if (/\bspawn\b|\beio\b|epipe|unexpected token|unexpected end of json|invalid json|resposta inválida/.test(raw)) {
        if (/enoent|not found|não foi encontrado/.test(raw)) return { code: "MISSING_EXECUTABLE", message: MISSING_EXECUTABLE_MESSAGE, retryable: false };
        return { code: "HELPER_ERROR", message: HELPER_ERROR_MESSAGE, retryable: true };
    }
    if (/secret[\s_-]*service|libsecret|safestorage|eacces|eperm|eexist|enotdir|not a directory|permission denied|access denied|read[- ]only|no space left|disk full|session.{0,80}(?:save|write|persistence|protect|decrypt|migrat|remove|delete)|(?:save|write|protect|decrypt|migrat|remove|delete).{0,80}session/.test(raw)) return { code: "SESSION_PERSISTENCE", message: "Não foi possível acessar o armazenamento local da sessão Proton.", retryable: true };
    if (/timeout|tempo limite|timed out/.test(raw)) return { code: "TIMEOUT", message: "O ProtonVPN demorou demais para responder.", retryable: true };
    if (/not found|enoent|não foi encontrado/.test(raw)) return { code: "MISSING_EXECUTABLE", message: MISSING_EXECUTABLE_MESSAGE, retryable: false };
    if (/network|connection|dns|tls|temporar|unreachable|reset/.test(raw)) return { code: "NETWORK_ERROR", message: "Não foi possível conectar aos servidores ProtonVPN.", retryable: true };
    return { code: "UNKNOWN", message: "Não foi possível concluir a operação ProtonVPN.", retryable: true };
}

function classifyStructuredProtonCode(value: unknown): { code: ProtonLoginErrorCode; message: string; retryable: boolean } | null {
    if (typeof value !== "string") return null;
    switch (value.trim().toUpperCase()) {
        case "CAPTCHA_REQUIRED": return { code: "CAPTCHA_REQUIRED", message: "O Proton solicitou uma verificação de segurança.", retryable: true };
        case "CAPTCHA_INVALID": return { code: "CAPTCHA_INVALID", message: "A verificação de segurança expirou ou foi recusada.", retryable: true };
        case "CAPTCHA_CANCELLED": return { code: "CAPTCHA_CANCELLED", message: "A verificação Proton foi cancelada.", retryable: true };
        case "TWO_FACTOR_REQUIRED": return { code: "TWO_FACTOR_REQUIRED", message: "Esta conta exige autenticação em duas etapas.", retryable: false };
        case "TWO_FACTOR_INVALID": return { code: "TWO_FACTOR_INVALID", message: "O código 2FA está incorreto ou expirou.", retryable: false };
        case "INVALID_CREDENTIALS": return { code: "INVALID_CREDENTIALS", message: "Usuário ou senha incorretos.", retryable: false };
        case "NETWORK_ERROR": return { code: "NETWORK_ERROR", message: "Não foi possível conectar aos servidores ProtonVPN.", retryable: true };
        case "TIMEOUT": return { code: "TIMEOUT", message: "O ProtonVPN demorou demais para responder.", retryable: true };
        case "MISSING_EXECUTABLE": return { code: "MISSING_EXECUTABLE", message: "O componente ProtonVPN não foi encontrado nesta instalação.", retryable: false };
        case "SESSION_PERSISTENCE": return { code: "SESSION_PERSISTENCE", message: "Não foi possível acessar o armazenamento local da sessão Proton.", retryable: true };
        case "HELPER_ERROR": return { code: "HELPER_ERROR", message: HELPER_ERROR_MESSAGE, retryable: true };
        case "CONFIGURATION_ERROR": return { code: "CONFIGURATION_ERROR", message: "A configuração da conta Proton está incompleta.", retryable: false };
        case "APP_VERSION_UNSUPPORTED": return { code: "APP_VERSION_UNSUPPORTED", message: APP_VERSION_UNSUPPORTED_MESSAGE, retryable: false };
        case "UNKNOWN": return { code: "UNKNOWN", message: "Não foi possível concluir a operação ProtonVPN.", retryable: true };
        default: return null;
    }
}

/**
 * Otimização, catálogo e rota manual mostram o erro cru do helper. Só a versão
 * recusada pela Proton vira a mensagem em português: pelo código do helper novo
 * ou, sem código, pelo texto 5003 do antigo. Qualquer outro erro segue como está.
 */
function appVersionRejection(result: ConfgenResult): string | null {
    const structured = classifyStructuredProtonCode(result.json?.code);
    if (structured) return structured.code === "APP_VERSION_UNSUPPORTED" ? structured.message : null;
    const detail = [result.json?.error, result.stderr, result.stdout].filter(value => typeof value === "string" && value.length > 0).join(" ");
    const classified = classifyProtonError(detail);
    return classified.code === "APP_VERSION_UNSUPPORTED" ? classified.message : null;
}

export function protonSessionFile(dataDir: string): string {
    return path.join(path.resolve(dataDir), "proton-session.json");
}

function temporaryProtonSessionFile(dataDir: string): string {
    // O helper pode ser cancelado ou retornar um desafio CAPTCHA antes de
    // concluir. Uma sessão em staging impede que essas tentativas toquem na
    // sessão canônica que ainda pode ser válida.
    return path.join(path.resolve(dataDir), `.protonvpn-session-${randomUUID().replaceAll("-", "")}.tmp`);
}

const PROTON_ENVELOPE_FORMAT = "electron-safe-storage";
const PROTON_ENVELOPE_VERSION = 1;
const SAFE_STORAGE_UNAVAILABLE_MESSAGE =
    "O armazenamento seguro do sistema (Secret Service / libsecret) não está disponível para proteger a sessão Proton.";

interface ProtonSessionEnvelope {
    version: number;
    format: string;
    ciphertext: string;
}

interface SafeStorageLike {
    isEncryptionAvailable(): boolean;
    encryptString(plainText: string): Buffer;
    decryptString(encrypted: Buffer): string;
}

function getSafeStorage(): SafeStorageLike | null {
    try {
        const globalScope = globalThis as unknown as { __GOLIVE_SAFE_STORAGE__?: SafeStorageLike; electron?: { safeStorage?: SafeStorageLike } };
        const override = globalScope.__GOLIVE_SAFE_STORAGE__;
        if (override && typeof override.isEncryptionAvailable === "function") return override;
    } catch {}
    try {
        const globalScope = globalThis as unknown as { electron?: { safeStorage?: SafeStorageLike } };
        const { electron } = globalScope;
        if (electron?.safeStorage && typeof electron.safeStorage.isEncryptionAvailable === "function") {
            return electron.safeStorage;
        }
    } catch {}
    try {
        const req = typeof require === "function" ? require : undefined;
        const electron = req ? (req("electron") as { safeStorage?: SafeStorageLike } | undefined) : undefined;
        if (electron?.safeStorage && typeof electron.safeStorage.isEncryptionAvailable === "function") {
            return electron.safeStorage;
        }
    } catch {}
    return null;
}

function isSafeStorageAvailable(): boolean {
    const storage = getSafeStorage();
    if (!storage) return false;
    try {
        return storage.isEncryptionAvailable() === true;
    } catch {
        return false;
    }
}

function encryptProtonSession(plainText: string): string {
    const storage = getSafeStorage();
    if (!storage || !storage.isEncryptionAvailable()) {
        throw new Error(SAFE_STORAGE_UNAVAILABLE_MESSAGE);
    }
    const encrypted = storage.encryptString(plainText);
    const envelope: ProtonSessionEnvelope = {
        version: PROTON_ENVELOPE_VERSION,
        format: PROTON_ENVELOPE_FORMAT,
        ciphertext: encrypted.toString("base64"),
    };
    return JSON.stringify(envelope, null, 2);
}

function decryptProtonSession(envelopeRaw: string): string {
    const storage = getSafeStorage();
    if (!storage || !storage.isEncryptionAvailable()) {
        throw new Error(SAFE_STORAGE_UNAVAILABLE_MESSAGE);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(envelopeRaw);
    } catch {
        throw new Error("A sessão Proton armazenada está corrompida ou ilegível.");
    }
    if (
        !parsed ||
        typeof parsed !== "object" ||
        (parsed as ProtonSessionEnvelope).version !== PROTON_ENVELOPE_VERSION ||
        (parsed as ProtonSessionEnvelope).format !== PROTON_ENVELOPE_FORMAT ||
        typeof (parsed as ProtonSessionEnvelope).ciphertext !== "string" ||
        !(parsed as ProtonSessionEnvelope).ciphertext.trim()
    ) {
        throw new Error("A sessão Proton armazenada não está no formato cifrado seguro.");
    }
    try {
        const buffer = Buffer.from((parsed as ProtonSessionEnvelope).ciphertext, "base64");
        return storage.decryptString(buffer);
    } catch {
        throw new Error("Não foi possível decifrar a sessão Proton com o armazenamento seguro do sistema.");
    }
}

// Sessão guardada apenas na memória deste processo.
//
// Algumas máquinas não têm armazenamento seguro utilizável: o Secret Service/
// libsecret não responde, o keyring está bloqueado ou o backend não é
// selecionado, e o Electron responde `isEncryptionAvailable() === false`. Antes
// disso o login era recusado por inteiro nessas máquinas -- o usuário não
// entrava nem com a senha correta. Agora a sessão autenticada vive só na
// memória deste processo: nada em texto claro fica no disco (o helper recebe
// uma cópia 0600 por operação, removida em `finally`) e a sessão deixa de valer
// quando o Discord reinicia, o que a UI avisa antes do login.
const inMemoryProtonSessions = new Map<string, string>();

export function protonSessionStorageMode(): ProtonSessionStorage {
    if (process.platform !== "linux") return "file";
    return isSafeStorageAvailable() ? "safe-storage" : "memory-only";
}

function rememberProtonSession(dataDir: string, plainText: string): void {
    inMemoryProtonSessions.set(dataDirKey(dataDir), plainText);
}

function forgetProtonSession(dataDir: string): void {
    inMemoryProtonSessions.delete(dataDirKey(dataDir));
}

function readRememberedProtonSession(dataDir: string): string | undefined {
    return inMemoryProtonSessions.get(dataDirKey(dataDir));
}

function isUsableSessionFile(file: string): boolean {
    try {
        const info = fs.lstatSync(file);
        return info.isFile() && !info.isSymbolicLink() && info.size > 0;
    } catch { return false; }
}

// Estado da sessão disponível para operar agora. `unreadable` é o arquivo
// cifrado que existe mas não pode ser aberto nesta execução (keyring ausente
// ou trocado) -- distinto de `none`, em que não há nada guardado.
type ProtonSessionAvailability = "memory" | "encrypted" | "plain" | "unreadable" | "none";

function protonSessionAvailability(dataDir: string): ProtonSessionAvailability {
    if (readRememberedProtonSession(dataDir) !== undefined) return "memory";
    const exists = isUsableSessionFile(protonSessionFile(dataDir));
    if (process.platform !== "linux") return exists ? "plain" : "none";
    if (!isSafeStorageAvailable()) return exists ? "unreadable" : "none";
    return exists ? "encrypted" : "none";
}

function writePrivateFileSync(target: string, content: string): void {
    let fd: number | undefined;
    try {
        fd = fs.openSync(target, "wx", 0o600);
        if (process.platform !== "win32") {
            try { fs.chmodSync(target, 0o600); } catch {}
        }
        fs.writeFileSync(fd, content, "utf8");
        try { fs.fsyncSync(fd); } catch {}
        fs.closeSync(fd);
        fd = undefined;
    } catch (error) {
        if (fd !== undefined) {
            try { fs.closeSync(fd); } catch {}
        }
        try { fs.rmSync(target, { force: true }); } catch {}
        throw error;
    }
}

function commitEncryptedSessionFromPlaintext(dataDir: string, plainTextStagingFile: string): boolean {
    let stagingEnvelope: string | undefined;
    try {
        if (!isUsableSessionFile(plainTextStagingFile)) return false;
        const plainText = fs.readFileSync(plainTextStagingFile, "utf8");
        const envelopeJson = encryptProtonSession(plainText);
        const target = protonSessionFile(dataDir);
        stagingEnvelope = temporaryProtonSessionFile(dataDir);
        writePrivateFileSync(stagingEnvelope, envelopeJson);
        fs.renameSync(stagingEnvelope, target);
        stagingEnvelope = undefined;
        if (process.platform !== "win32") {
            try { fs.chmodSync(target, 0o600); } catch {}
        }
        try { fs.rmSync(plainTextStagingFile, { force: true }); } catch {}
        return true;
    } catch {
        return false;
    } finally {
        if (stagingEnvelope !== undefined) {
            try { fs.rmSync(stagingEnvelope, { force: true }); } catch {}
        }
    }
}

// Materializa a sessão em memória numa cópia 0600 só para esta operação. Se o
// helper renovar o token, a memória é atualizada em vez do disco.
async function withMaterializedProtonSessionPlain<T>(
    dataDir: string,
    plainText: string,
    operation: (tempFile: string, commitIfUpdated: () => void) => Promise<T>,
): Promise<T> {
    const tempFile = temporaryProtonSessionFile(dataDir);
    writePrivateFileSync(tempFile, plainText);
    const commitIfUpdated = () => {
        try {
            if (!fs.existsSync(tempFile)) return;
            const updated = fs.readFileSync(tempFile, "utf8");
            if (updated && updated.trim() && updated !== plainText) rememberProtonSession(dataDir, updated);
        } catch {}
    };
    try {
        return await operation(tempFile, commitIfUpdated);
    } finally {
        try { fs.rmSync(tempFile, { force: true }); } catch {}
    }
}

function withMaterializedProtonSessionPlainSync<T>(
    dataDir: string,
    plainText: string,
    operation: (tempFile: string) => T,
): T {
    const tempFile = temporaryProtonSessionFile(dataDir);
    writePrivateFileSync(tempFile, plainText);
    try {
        return operation(tempFile);
    } finally {
        try { fs.rmSync(tempFile, { force: true }); } catch {}
    }
}

// Resolve a origem da sessão para a operação pedida. Todos os caminhos entregam
// ao helper apenas um arquivo regular 0600.
async function withProtonSession<T>(
    dataDir: string,
    availability: ProtonSessionAvailability,
    operation: (sessionFile: string, commitIfUpdated: () => void) => Promise<T>,
): Promise<T> {
    if (availability === "memory") return withMaterializedProtonSessionPlain(dataDir, readRememberedProtonSession(dataDir) ?? "", operation);
    if (availability === "encrypted") return withMaterializedProtonSession(dataDir, operation);
    if (availability === "plain") return operation(protonSessionFile(dataDir), () => {});
    throw new Error("Sessão Proton não encontrada.");
}

// Grava a sessão recém-autenticada. Sem armazenamento seguro no Linux nada em
// texto claro vai para o disco: a sessão fica na memória e o retorno é `false`
// para a UI avisar que ela vale só nesta execução. Falha de escrita também cai
// na memória -- o usuário não perde o login por causa do disco.
function persistProtonSession(dataDir: string, stagingFile: string, plainText: string): boolean {
    if (process.platform === "linux") {
        if (!isSafeStorageAvailable()) {
            rememberProtonSession(dataDir, plainText);
            return false;
        }
        if (commitEncryptedSessionFromPlaintext(dataDir, stagingFile)) return true;
        rememberProtonSession(dataDir, plainText);
        return false;
    }
    if (commitProtonSessionFile(stagingFile, protonSessionFile(dataDir))) return true;
    rememberProtonSession(dataDir, plainText);
    return false;
}

async function withMaterializedProtonSession<T>(
    dataDir: string,
    operation: (tempFile: string, commitIfUpdated: () => void) => Promise<T>,
): Promise<T> {
    const canonical = protonSessionFile(dataDir);
    if (!isUsableSessionFile(canonical)) {
        throw new Error("A sessão Proton armazenada não é um arquivo regular.");
    }
    const rawEnvelope = fs.readFileSync(canonical, "utf8");
    const plainText = decryptProtonSession(rawEnvelope);
    const tempFile = temporaryProtonSessionFile(dataDir);
    writePrivateFileSync(tempFile, plainText);

    const commitIfUpdated = () => {
        try {
            if (!fs.existsSync(tempFile)) return;
            const updated = fs.readFileSync(tempFile, "utf8");
            if (updated && updated.trim() && updated !== plainText) {
                commitEncryptedSessionFromPlaintext(dataDir, tempFile);
            }
        } catch {}
    };

    try {
        return await operation(tempFile, commitIfUpdated);
    } finally {
        try { fs.rmSync(tempFile, { force: true }); } catch {}
    }
}

function withMaterializedProtonSessionSync<T>(
    dataDir: string,
    operation: (tempFile: string) => T,
): T {
    const canonical = protonSessionFile(dataDir);
    if (!isUsableSessionFile(canonical)) {
        throw new Error("A sessão Proton armazenada não é um arquivo regular.");
    }
    const rawEnvelope = fs.readFileSync(canonical, "utf8");
    const plainText = decryptProtonSession(rawEnvelope);
    const tempFile = temporaryProtonSessionFile(dataDir);
    writePrivateFileSync(tempFile, plainText);
    try {
        return operation(tempFile);
    } finally {
        try { fs.rmSync(tempFile, { force: true }); } catch {}
    }
}

function commitProtonSessionFile(staging: string, target: string): boolean {
    try {
        const info = fs.lstatSync(staging);
        if (!info.isFile() || info.isSymbolicLink() || info.size <= 0) return false;
        // rename é a troca atômica no mesmo diretório; no Windows o runtime
        // usa MoveFileEx com substituição do arquivo de destino.
        fs.renameSync(staging, target);
        if (process.platform !== "win32") {
            try { fs.chmodSync(target, 0o600); } catch {}
        }
        return true;
    } catch {
        return false;
    }
}

function readSessionUsername(dataDir: string, sessionFile: string): string {
    const executable = path.resolve(findProtonConfgenExe(dataDir));
    const stdout = execFileSync(executable, ["-session-file", sessionFile, "-session-username", "-json"], {
        windowsHide: true,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5_000,
    });
    const value = parseConfgenJson(stdout);
    if (value?.success !== true || typeof value.username !== "string" || value.username.length > MAX_PROTON_USERNAME_LENGTH) return "";
    return normalizeProtonUsername(value.username);
}

export function savedSessionUsername(dataDir: string): string {
    try {
        const availability = protonSessionAvailability(dataDir);
        // Arquivo cifrado que não abre nesta execução não tem usuário a devolver:
        // o login será pedido de novo e substituirá a sessão.
        if (availability === "none" || availability === "unreadable") return "";
        if (availability === "memory")
            return withMaterializedProtonSessionPlainSync(dataDir, readRememberedProtonSession(dataDir) ?? "", tempFile => readSessionUsername(dataDir, tempFile));
        if (availability === "encrypted")
            return withMaterializedProtonSessionSync(dataDir, tempFile => readSessionUsername(dataDir, tempFile));
        return readSessionUsername(dataDir, protonSessionFile(dataDir));
    } catch { return ""; }
}

function cleanupSessionTempFiles(dataDir: string): boolean {
    const resolved = path.resolve(dataDir);
    let stat: fs.Stats;
    try { stat = fs.lstatSync(resolved); }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    let ok = true;
    try {
        for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
            if (!SESSION_TEMP_FILE_RE.test(entry.name)) continue;
            if (entry.isDirectory() && !entry.isSymbolicLink()) continue;
            try { fs.rmSync(path.join(resolved, entry.name), { force: true }); }
            catch { ok = false; }
        }
    } catch { return false; }
    return ok;
}

function deleteSessionArtifacts(dataDir: string): boolean {
    const resolved = path.resolve(dataDir);
    let stat: fs.Stats;
    try { stat = fs.lstatSync(resolved); }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    try {
        fs.rmSync(protonSessionFile(resolved), { force: true });
        return cleanupSessionTempFiles(resolved);
    } catch { return false; }
}

function sessionCheckFailure(rawValue: unknown, structuredCode?: unknown): { code: ProtonSessionCheckCode; error: string } {
    const raw = safeDiagnosticDetail(rawValue, 600).toLowerCase();
    // A versão recusada não invalida a sessão guardada: ela volta a servir depois
    // da atualização. Vem antes do padrão "authentication" de INVALID_SESSION.
    if (classifyStructuredProtonCode(structuredCode)?.code === "APP_VERSION_UNSUPPORTED" || APP_VERSION_UNSUPPORTED_RE.test(raw))
        return { code: "APP_VERSION_UNSUPPORTED", error: APP_VERSION_UNSUPPORTED_MESSAGE };
    if (/timeout|tempo limite|timed out/.test(raw)) return { code: "TIMEOUT", error: "A verificação da sessão Proton demorou demais." };
    if (/not found|enoent|spawn|não foi encontrado/.test(raw)) return { code: "MISSING_EXECUTABLE", error: "O componente ProtonVPN não foi encontrado nesta instalação." };
    if (/secret[\s_-]*service|libsecret|safestorage|eacces|eperm|eexist|enotdir|not a directory|permission denied|access denied|read[- ]only|no space left|disk full|session.{0,80}(?:save|write|persistence|protect|decrypt|migrat|remove|delete)|(?:save|write|protect|decrypt|migrat|remove|delete).{0,80}session/.test(raw)) return { code: "SESSION_PERSISTENCE", error: "Não foi possível acessar o armazenamento local da sessão Proton." };
    if (/network|connection|dns|tls|temporar|unreachable|reset|servidor|rede/.test(raw)) return { code: "NETWORK_ERROR", error: "Não foi possível verificar a sessão Proton por causa da rede." };
    if (/invalid|expired|session|token|unauthori[sz]ed|authentication/.test(raw)) return { code: "INVALID_SESSION", error: "A sessão Proton está inválida ou expirada." };
    return { code: "UNKNOWN", error: "Não foi possível verificar a sessão Proton." };
}

export function parseCaptchaUrl(rawUrl: string): { url: string; challenge: string; origin: string } | null {
    try {
        const parsed = new URL(rawUrl);
        const challenge = parsed.searchParams.get("Token")?.trim() || "";
        const host = parsed.hostname.toLowerCase();
        if (parsed.protocol !== "https:" || parsed.port !== "" || parsed.username || parsed.password || host !== "vpn-api.proton.me") return null;
        if (parsed.searchParams.getAll("Token").length !== 1) return null;
        if (parsed.pathname !== "/core/v4/captcha" || challenge.length < 3 || challenge.length > 4096) return null;
        if (/[\u0000-\u001f\u007f]/.test(challenge)) return null;
        const clean = new URL("/core/v4/captcha", parsed.origin);
        clean.searchParams.set("Token", challenge);
        return { url: clean.toString(), challenge, origin: clean.origin };
    } catch { return null; }
}

export function validateCaptchaResponse(value: unknown, challenge: string): value is string {
    if (typeof value !== "string") return false;
    const token = value.trim();
    if (token.length < 3 || token.length > 16_384 || !challenge || challenge.length > 4096 || /[\r\n]/.test(challenge) || token !== value) return false;
    return token.startsWith(`${challenge}:`) && token.length > challenge.length + 1 && !/[\r\n]/.test(token);
}

function ensureDataDir(dataDir: string): void {
    const resolved = path.resolve(dataDir);
    let ancestor = resolved;
    const { root } = path.parse(ancestor);
    while (ancestor !== root) {
        try {
            if (fs.lstatSync(ancestor).isSymbolicLink()) throw new Error("A pasta privada da sessão Proton não pode conter links simbólicos.");
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        ancestor = path.dirname(ancestor);
    }
    try {
        const directoryInfo = fs.lstatSync(resolved);
        if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) throw new Error("A pasta privada da sessão Proton não é um diretório regular.");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
    }
    const directoryInfo = fs.lstatSync(resolved);
    if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) throw new Error("A pasta privada da sessão Proton não é um diretório regular.");
    if (process.platform !== "win32") fs.chmodSync(resolved, 0o700);
}

export async function checkProtonSession(dataDir: string, username: string): Promise<ProtonSessionCheckResult> {
    const requestedUsername = normalizeProtonUsername(username);
    if (!requestedUsername || requestedUsername.length > MAX_PROTON_USERNAME_LENGTH) return { valid: false, error: "Usuário Proton não especificado." };
    try {
        ensureDataDir(dataDir);
    } catch {
        return { valid: false, code: "SESSION_PERSISTENCE", error: "Não foi possível acessar o armazenamento local da sessão Proton." };
    }
    const availability = protonSessionAvailability(dataDir);
    if (availability === "none") {
        return { valid: false, code: "INVALID_SESSION", error: "Sessão Proton não encontrada." };
    }
    if (availability === "unreadable") {
        // O arquivo existe, mas o armazenamento seguro desta execução não abre o
        // envelope (keyring ausente ou trocado). Um login novo resolve.
        return { valid: false, code: "SESSION_PERSISTENCE", error: SAFE_STORAGE_UNAVAILABLE_MESSAGE };
    }
    try {
        return await withProtonSession(dataDir, availability, async (tempFile, commitIfUpdated) => {
            const result = await runConfgen({ args: ["-username", requestedUsername, "-session-file", tempFile, "-check-session", "-json"], runtimeDirectory: dataDir });
            if (result.code === 0 && result.json?.valid === true) {
                const returnedUsername = typeof result.json.username === "string" ? normalizeProtonUsername(result.json.username) : "";
                if (!returnedUsername || returnedUsername.length > MAX_PROTON_USERNAME_LENGTH || !usernamesMatch(requestedUsername, returnedUsername)) return { valid: false, code: "UNKNOWN", error: ACCOUNT_MISMATCH_ERROR };
                commitIfUpdated();
                return { valid: true, username: returnedUsername, expiresIn: typeof result.json.expiresIn === "string" ? result.json.expiresIn : undefined };
            }
            const failure = sessionCheckFailure(result.json?.error || result.stderr || "Sessão Proton inválida ou não encontrada.", result.json?.code);
            return { valid: false, ...failure };
        });
    } catch (error) {
        return { valid: false, ...sessionCheckFailure(error) };
    }
}

export function normalizeProtonPlan(value: unknown): ProtonPlanResult {
    if (value === null || typeof value !== "object") return { success: false, status: "unknown", error: GENERIC_PLAN_ERROR };
    const raw = value as Record<string, unknown>;
    if (raw.success !== true || !Number.isInteger(raw.maxTier) || Number(raw.maxTier) < 0) return { success: false, status: "unknown", error: GENERIC_PLAN_ERROR };
    const result: ProtonPlanResult = { success: true, status: Number(raw.maxTier) === 0 ? "free" : "premium", maxTier: Number(raw.maxTier), checkedAt: new Date().toISOString() };
    for (const key of ["planName", "planTitle"] as const) if (typeof raw[key] === "string" && raw[key].trim()) result[key] = raw[key].trim().slice(0, 120);
    return result;
}

export async function getProtonPlan(dataDir: string, username: string, log?: RunConfgenOptions["log"]): Promise<ProtonPlanResult> {
    const requestedUsername = normalizeProtonUsername(username);
    if (!requestedUsername || requestedUsername.length > MAX_PROTON_USERNAME_LENGTH) return { success: false, status: "unknown", error: "Sessão Proton não encontrada." };
    try {
        ensureDataDir(dataDir);
    } catch {
        return { success: false, status: "unknown", error: "Não foi possível acessar o armazenamento local da sessão Proton." };
    }
    const availability = protonSessionAvailability(dataDir);
    if (availability === "none") {
        return { success: false, status: "unknown", error: "Sessão Proton não encontrada." };
    }
    if (availability === "unreadable") {
        return { success: false, status: "unknown", error: SAFE_STORAGE_UNAVAILABLE_MESSAGE };
    }
    try {
        return await withProtonSession(dataDir, availability, async (tempFile, commitIfUpdated) => {
            const result = await runConfgen({ args: ["-username", requestedUsername, "-session-file", tempFile, "-check-plan", "-json"], timeoutMs: 10_000, runtimeDirectory: dataDir, log });
            if (result.code === 0) {
                commitIfUpdated();
                return normalizeProtonPlan(result.json);
            }
            return { success: false, status: "unknown", error: GENERIC_PLAN_ERROR };
        });
    } catch (error) {
        log?.("warn", "falha ao consultar plano Proton", { erro: logError(error) });
        return { success: false, status: "unknown", error: GENERIC_PLAN_ERROR };
    }
}

export async function loginProton(
    dataDir: string,
    username: string,
    password?: string,
    twoFactorCode?: string,
    humanVerificationToken?: string,
    log?: RunConfgenOptions["log"],
): Promise<ProtonLoginResult> {
    const requestedUsername = normalizeProtonUsername(username);
    if (!requestedUsername || requestedUsername.length > MAX_PROTON_USERNAME_LENGTH) return { success: false, code: "CONFIGURATION_ERROR", message: "Informe o usuário Proton.", retryable: false };
    if (typeof password !== "string" || password.length === 0) return { success: false, code: "CONFIGURATION_ERROR", message: "Informe a senha Proton.", retryable: false };
    const key = dataDirKey(dataDir);
    const generation = protonLoginGenerations.get(key) ?? 0;
    return withProtonLoginLock(dataDir, async () => {
        if ((protonLoginGenerations.get(key) ?? 0) !== generation) return cancelledLoginResult();
        try {
            ensureDataDir(dataDir);
        } catch {
            return { success: false, code: "SESSION_PERSISTENCE", message: "Não foi possível acessar o armazenamento local da sessão Proton.", error: "Não foi possível acessar o armazenamento local da sessão Proton.", retryable: true };
        }
        const controller = new AbortController();
        activeProtonLogins.set(key, controller);
        const stagedSessionFile = temporaryProtonSessionFile(dataDir);
        const args = ["-username", requestedUsername, "-session-file", stagedSessionFile, "-login-only", "-json", "-stdin-secrets"];
        const stdin = `${JSON.stringify({
            password,
            twoFactorCode: twoFactorCode ?? "",
            humanVerificationToken: humanVerificationToken ?? "",
        })}\n`;
        try {
            const result = await runConfgen({ args, stdin, timeoutMs: 25_000, signal: controller.signal, runtimeDirectory: dataDir, log });
            if ((protonLoginGenerations.get(key) ?? 0) !== generation) {
                return cancelledLoginResult();
            }
            const structured = classifyStructuredProtonCode(result.json?.code);
            if (structured) {
                const captchaUrl = (structured.code === "CAPTCHA_REQUIRED" || structured.code === "CAPTCHA_INVALID") && typeof result.json?.captchaUrl === "string"
                    ? parseCaptchaUrl(result.json.captchaUrl)?.url
                    : undefined;
                return { success: false, ...structured, error: structured.message, captchaUrl };
            }
            if (typeof result.json?.success !== "boolean") {
                // O helper sempre responde com `success`; sem essa chave o
                // processo terminou sem entregar uma resposta contratual.
                return { success: false, code: "HELPER_ERROR", message: HELPER_ERROR_MESSAGE, error: HELPER_ERROR_MESSAGE, retryable: true };
            }
            if (result.code === 0 && result.json?.success === true) {
                const returnedUsername = typeof result.json.username === "string" ? normalizeProtonUsername(result.json.username) : "";
                if (!returnedUsername || returnedUsername.length > MAX_PROTON_USERNAME_LENGTH || !usernamesMatch(requestedUsername, returnedUsername)) return { success: false, code: "UNKNOWN", message: ACCOUNT_MISMATCH_ERROR, error: ACCOUNT_MISMATCH_ERROR, retryable: false };
                if (!isUsableSessionFile(stagedSessionFile)) {
                    return { success: false, code: "SESSION_PERSISTENCE", message: "A autenticação terminou, mas a sessão Proton não pôde ser preparada.", error: "A autenticação terminou, mas a sessão Proton não pôde ser preparada.", retryable: true };
                }
                const stagedPlainText = fs.readFileSync(stagedSessionFile, "utf8");
                const persisted = persistProtonSession(dataDir, stagedSessionFile, stagedPlainText);
                return {
                    success: true,
                    username: returnedUsername,
                    persisted,
                    message: persisted
                        ? "Autenticação Proton concluída."
                        : "Autenticação Proton concluída; esta máquina não guarda a sessão, então ela vale só nesta execução do Discord.",
                };
            }
            const detail = [result.json?.code, result.json?.error, result.stderr, result.stdout].filter(value => typeof value === "string" && value.length > 0).join(" ");
            const classified = classifyProtonError(detail);
            return { success: false, ...classified, error: classified.message };
        } catch (error) {
            if (controller.signal.aborted) {
                return cancelledLoginResult();
            }
            const classified = classifyProtonError(error);
            log?.("error", "falha ao executar login Proton", { codigo: classified.code, erro: logError(error) });
            return { success: false, ...classified, error: classified.message };
        } finally {
            if (activeProtonLogins.get(key) === controller) activeProtonLogins.delete(key);
            cleanupSessionTempFiles(dataDir);
        }
    });
}

function finitePositive(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export async function generateOptimalProtonConfig(
    dataDir: string,
    options: {
        username: string;
        country?: string;
        freeOnly?: boolean;
        autoPing?: boolean;
        avoidFreeMexico?: boolean;
        speedTest?: boolean;
        signal?: AbortSignal;
        onProgress?: (progress: ProtonOptimizationProgress) => void;
        log?: RunConfgenOptions["log"];
    },
): Promise<ProtonOptimizationResult> {
    const requestedUsername = normalizeProtonUsername(options.username);
    if (!requestedUsername || requestedUsername.length > MAX_PROTON_USERNAME_LENGTH) return { success: false, error: "Sessão Proton não encontrada." };
    try {
        ensureDataDir(dataDir);
    } catch {
        return { success: false, error: "Não foi possível acessar o armazenamento local da sessão Proton." };
    }
    const availability = protonSessionAvailability(dataDir);
    if (availability === "none") {
        return { success: false, error: "Sessão Proton não encontrada." };
    }
    if (availability === "unreadable") {
        return { success: false, error: SAFE_STORAGE_UNAVAILABLE_MESSAGE };
    }

    const runGeneration = async (sessionFileToUse: string, commitIfUpdated?: () => void): Promise<ProtonOptimizationResult> => {
        const output = path.join(dataDir, "wireguard.conf");
        const staging = path.join(dataDir, `.wireguard.conf.${randomUUID()}.tmp`);
        const args = ["-username", requestedUsername, "-session-file", sessionFileToUse, "-output", staging, "-json", "-ipv6", "-exclude-countries", automaticExcludedCountries(options)];
        if (protonNeedsAutoPing(options)) args.push("-auto-ping");
        if (options.speedTest) {
            // A prova HTTPS do Discord é diagnóstica: não pode reprovar uma rota que já formou o túnel e mediu tráfego.
            args.push("-speed-test", "-progress-json");
        }
        if (options.freeOnly !== false) args.push("-free-only");
        if (options.country?.trim()) args.push("-countries", options.country.trim());

        try {
            // Os eventos "preparing" da verificação rápida nomeiam cada finalista
            // testada: a sonda estendida de diagnóstico usa a primeira delas.
            const probedServers: string[] = [];
            const onProgress: RunConfgenOptions["onProgress"] = progress => {
                if (progress.phase === "preparing" && progress.server && !probedServers.includes(progress.server)) probedServers.push(progress.server);
                options.onProgress?.(progress);
            };
            const result = options.speedTest
                ? await runIsolatedSpeedSelection(args, options.signal, onProgress, options.log, dataDir)
                : await runConfgen({ args, timeoutMs: 60_000, signal: options.signal, runtimeDirectory: dataDir, onProgress, log: options.log });
            const measured = !options.speedTest || (finitePositive(result.json?.downloadMbps) && finitePositive(result.json?.uploadMbps));
            if (result.code === 0 && result.json?.success === true && measured && fs.existsSync(staging)) {
                if (options.signal?.aborted) throw abortError();
                fs.renameSync(staging, output);
                if (process.platform !== "win32") {
                    try { fs.chmodSync(output, 0o600); } catch {}
                }
                commitIfUpdated?.();
                return {
                    success: true,
                    server: typeof result.json.server === "string" ? result.json.server : undefined,
                    country: typeof result.json.country === "string" ? result.json.country : undefined,
                    city: typeof result.json.city === "string" ? result.json.city : undefined,
                    tier: typeof result.json.tier === "string" ? result.json.tier : undefined,
                    load: finitePositive(result.json.load) ? result.json.load : undefined,
                    score: finitePositive(result.json.score) ? result.json.score : undefined,
                    pingMs: finitePositive(result.json.pingMs) ? result.json.pingMs : undefined,
                    downloadMbps: finitePositive(result.json.downloadMbps) ? result.json.downloadMbps : undefined,
                    uploadMbps: finitePositive(result.json.uploadMbps) ? result.json.uploadMbps : undefined,
                    speedTested: Number.isInteger(result.json.speedTested) ? Number(result.json.speedTested) : undefined,
                    speedSucceeded: Number.isInteger(result.json.speedSucceeded) ? Number(result.json.speedSucceeded) : undefined,
                    endpoint: typeof result.json.endpoint === "string" ? result.json.endpoint : undefined,
                    confFile: output,
                };
            }
            const outdated = appVersionRejection(result);
            if (outdated) return { success: false, error: outdated };
            const helperError = result.json && typeof result.json.error === "string" ? result.json.error : "";
            let failure = safeDiagnosticDetail(helperError || result.stderr || "Falha ao gerar a configuração Proton.");
            if (options.speedTest && !options.signal?.aborted && probedServers.length > 0 &&
                helperError.includes("nenhum candidato respondeu pelo túnel")) {
                // O helper só devolve o erro agregado quando descarta as doze
                // finalistas — igual para falha de handshake, DNS, TLS ou HTTP.
                // A sonda estendida separa as etapas para a falha não virar um
                // descarte silencioso de todas as rotas.
                const diagnosis = await diagnoseSpeedPreflightFailure({
                    dataDir,
                    sessionFile: sessionFileToUse,
                    username: requestedUsername,
                    server: probedServers[0],
                    freeOnly: options.freeOnly,
                    country: options.country,
                    signal: options.signal,
                    log: options.log,
                });
                if (diagnosis) failure = safeDiagnosticDetail(`${failure} · ${diagnosis}`, 700);
            }
            return { success: false, error: failure };
        } catch (error) {
            if (error instanceof Error && error.name === "AbortError") throw error;
            options.log?.("error", "falha ao gerar configuração Proton", { erro: logError(error) });
            return { success: false, error: logError(error) };
        } finally {
            try { fs.rmSync(staging, { force: true }); } catch {}
            cleanupSessionTempFiles(dataDir);
        }
    };

    return withProtonSession(dataDir, availability, (tempFile, commitIfUpdated) => runGeneration(tempFile, commitIfUpdated));
}

type SpeedPreflightDiagnosisOptions = {
    dataDir: string;
    sessionFile: string;
    username: string;
    server: string;
    freeOnly?: boolean;
    country?: string;
    signal?: AbortSignal;
    log?: RunConfgenOptions["log"];
};

/**
 * Quando a verificação rápida descarta todas as finalistas, o helper devolve só
 * o erro agregado — igual para falha de handshake, DNS, TLS ou HTTP. Esta sonda
 * estendida (15 s do `-manual-probe`, contra os 6 s da verificação rápida) roda
 * na finalista que respondeu ao ping e devolve a etapa que falhou; se ela
 * responder pelo túnel, o descarte veio do limite de tempo e a rota continua
 * aplicável pela seleção manual. O staging sai no finally: nenhuma troca de
 * perfil acontece aqui.
 */
async function diagnoseSpeedPreflightFailure(options: SpeedPreflightDiagnosisOptions): Promise<string | null> {
    const staging = path.join(options.dataDir, `.wireguard.conf.diagnostico-${randomUUID()}.tmp`);
    const args = ["-username", options.username, "-session-file", options.sessionFile, "-server", options.server, "-output", staging, "-json", "-ipv6", "-manual-probe", "-exclude-countries", "BR"];
    if (options.freeOnly !== false) args.push("-free-only");
    if (options.country?.trim()) args.push("-countries", options.country.trim());
    options.log?.("info", "sonda estendida da verificação rápida", { servidor: options.server });
    try {
        const result = await runConfgen({ args, timeoutMs: 45_000, runtimeDirectory: options.dataDir, signal: options.signal, log: options.log });
        const { json } = result;
        if (result.code === 0 && json?.success === true && json?.manual === true && json?.preflight === "success") {
            return `sonda estendida (15 s) em ${options.server}: a rota respondeu pelo túnel — o limite de 6 s expirou nesta rede; escolha essa rota na seleção manual para aplicá-la.`;
        }
        return `sonda estendida (15 s) em ${options.server}: ${safeDiagnosticDetail(json?.error || result.stderr || "sem detalhe do helper", 200)}`;
    } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return null;
        options.log?.("warn", "sonda estendida da verificação rápida falhou", { erro: logError(error) });
        return `sonda estendida (15 s) em ${options.server}: helper indisponível (${safeDiagnosticDetail(error, 120)})`;
    } finally {
        try { fs.rmSync(staging, { force: true }); } catch {}
    }
}

export interface ProtonRouteCatalogEntry {
    server: string;
    country: string;
    city: string;
    tier: string;
    load: number;
    score: number;
    /** Só existe quando a medição regional terminou dentro do limite válido. */
    pingMs?: number;
}

export interface ProtonRouteCatalogOptions {
    username: string;
    country?: string;
    freeOnly?: boolean;
    autoPing?: boolean;
    signal?: AbortSignal;
    onProgress?: (progress: ProtonOptimizationProgress) => void;
    log?: RunConfgenOptions["log"];
}

export interface ProtonRouteCatalogResult {
    success: boolean;
    routes?: ProtonRouteCatalogEntry[];
    error?: string;
}

export interface ProtonManualRouteOptions {
    username: string;
    server: string;
    country?: string;
    freeOnly?: boolean;
    signal?: AbortSignal;
    onProgress?: (progress: ProtonOptimizationProgress) => void;
    log?: RunConfgenOptions["log"];
}

export interface ProtonManualRouteResult {
    success: boolean;
    manual?: boolean;
    server?: string;
    country?: string;
    city?: string;
    tier?: string;
    load?: number;
    score?: number;
    pingMs?: number;
    endpoint?: string;
    preflight?: string;
    confFile?: string;
    staged?: boolean;
    error?: string;
}

// Fonte única da sessão protegida para as operações de catálogo e de rota
// manual: entrega a disponibilidade já resolvida ou o motivo sanitizado.
function resolveProtonSession(dataDir: string): { availability: ProtonSessionAvailability } | { error: string } {
    try {
        ensureDataDir(dataDir);
    } catch {
        return { error: "Não foi possível acessar o armazenamento local da sessão Proton." };
    }
    const availability = protonSessionAvailability(dataDir);
    if (availability === "none") return { error: "Sessão Proton não encontrada." };
    if (availability === "unreadable") return { error: SAFE_STORAGE_UNAVAILABLE_MESSAGE };
    return { availability };
}

/**
 * Valida a lista pública de rotas. Metadados fora do contrato invalidam o
 * catálogo inteiro; uma medição de ping inválida apenas deixa a rota sem ping.
 */
function parseProtonRouteCatalog(raw: unknown): ProtonRouteCatalogEntry[] | null {
    if (!Array.isArray(raw)) return null;
    const routes: ProtonRouteCatalogEntry[] = [];
    for (const item of raw) {
        if (item === null || typeof item !== "object") return null;
        const entry = item as Record<string, unknown>;
        const server = typeof entry.server === "string" ? entry.server.trim() : "";
        const country = typeof entry.country === "string" ? entry.country.trim() : "";
        const city = typeof entry.city === "string" ? entry.city.trim() : "";
        const tier = typeof entry.tier === "string" ? entry.tier.trim() : "";
        const load = Number(entry.load);
        const score = Number(entry.score);
        if (!server || server.length > MAX_ROUTE_TEXT_LENGTH ||
            !country || country.length > MAX_ROUTE_TEXT_LENGTH ||
            city.length > MAX_ROUTE_TEXT_LENGTH ||
            !tier || tier.length > MAX_ROUTE_TEXT_LENGTH ||
            !Number.isFinite(load) || load < 0 || load > 100 ||
            !Number.isFinite(score) || score < 0) {
            return null;
        }
        const measuredPing = Number(entry.pingMs);
        const pingMs = finitePositive(measuredPing) && measuredPing < MAX_VALID_PING_MS ? measuredPing : undefined;
        routes.push({ server, country, city, tier, load, score, ...(pingMs === undefined ? {} : { pingMs }) });
    }
    return routes;
}

/**
 * Catálogo público da conta com filtros atuais e ping regional progressivo.
 * Não pede certificado, não cria chave ou perfil e não abre túnel: a sessão
 * autenticada só autentica a consulta. Endpoint, peer, chave e conteúdo de
 * configuração nunca entram no resultado.
 */
export async function generateProtonRouteCatalog(
    dataDir: string,
    options: ProtonRouteCatalogOptions,
): Promise<ProtonRouteCatalogResult> {
    const requestedUsername = normalizeProtonUsername(options.username);
    if (!requestedUsername || requestedUsername.length > MAX_PROTON_USERNAME_LENGTH) return { success: false, error: "Sessão Proton não encontrada." };
    const session = resolveProtonSession(dataDir);
    if ("error" in session) return { success: false, error: session.error };

    const runCatalog = async (sessionFileToUse: string): Promise<ProtonRouteCatalogResult> => {
        const args = ["-username", requestedUsername, "-session-file", sessionFileToUse, "-route-catalog", "-json", "-exclude-countries", "BR"];
        if (protonNeedsAutoPing(options)) args.push("-auto-ping");
        if (options.onProgress) args.push("-progress-json");
        if (options.country?.trim()) args.push("-countries", options.country.trim());
        if (options.freeOnly !== false) args.push("-free-only");
        try {
            const result = await runConfgen({ args, timeoutMs: 60_000, signal: options.signal, runtimeDirectory: dataDir, onProgress: options.onProgress, log: options.log });
            const { json } = result;
            if (result.code !== 0 || json?.success !== true) {
                return { success: false, error: appVersionRejection(result) ?? safeDiagnosticDetail(json?.error || result.stderr || result.stdout || "Não foi possível carregar o catálogo de rotas ProtonVPN.") };
            }
            const routes = parseProtonRouteCatalog(json?.routes);
            if (routes === null) return { success: false, error: INVALID_CATALOG_ERROR };
            if (routes.length === 0) return { success: false, error: EMPTY_CATALOG_ERROR };
            return { success: true, routes };
        } catch (error) {
            if (error instanceof Error && error.name === "AbortError") throw error;
            options.log?.("error", "falha ao carregar catálogo de rotas Proton", { erro: logError(error) });
            return { success: false, error: logError(error) };
        }
    };

    return withProtonSession(dataDir, session.availability, sessionFileToUse => runCatalog(sessionFileToUse));
}

/**
 * Valida a rota escolhida pelo usuário com `-manual-probe` e só então substitui
 * o perfil Proton pelo arquivo de staging. Qualquer falha deixa o perfil
 * anterior intacto: ping isolado não prova que a rota funciona.
 */
export async function generateManualProtonConfig(
    dataDir: string,
    options: ProtonManualRouteOptions,
): Promise<ProtonManualRouteResult> {
    const requestedUsername = normalizeProtonUsername(options.username);
    const requestedServer = typeof options.server === "string" ? options.server.trim() : "";
    if (!requestedUsername || requestedUsername.length > MAX_PROTON_USERNAME_LENGTH) return { success: false, error: "Sessão Proton não encontrada." };
    if (!requestedServer || requestedServer.length > MAX_ROUTE_TEXT_LENGTH) return { success: false, error: "Nenhuma rota ProtonVPN foi selecionada." };
    const session = resolveProtonSession(dataDir);
    if ("error" in session) return { success: false, error: session.error };

    const runProbe = async (sessionFileToUse: string, commitIfUpdated?: () => void): Promise<ProtonManualRouteResult> => {
        const output = path.join(dataDir, "wireguard.conf");
        const staging = path.join(dataDir, `.wireguard.conf.${randomUUID()}.tmp`);
        const args = ["-username", requestedUsername, "-session-file", sessionFileToUse, "-server", requestedServer, "-output", staging, "-json", "-ipv6", "-manual-probe", "-exclude-countries", "BR"];
        if (options.onProgress) args.push("-progress-json");
        if (options.freeOnly !== false) args.push("-free-only");
        if (options.country?.trim()) args.push("-countries", options.country.trim());
        options.log?.("info", "validando rota ProtonVPN escolhida manualmente", { servidor: requestedServer, pais: options.country?.trim() || "AUTO" });
        try {
            const result = await runConfgen({ args, timeoutMs: 60_000, signal: options.signal, runtimeDirectory: dataDir, onProgress: options.onProgress, log: options.log });
            const { json } = result;
            const pingMs = Number(json?.pingMs);
            const validated = result.code === 0 && json?.success === true && json?.manual === true &&
                json?.preflight === "success" &&
                typeof json.server === "string" && json.server.trim() === requestedServer &&
                finitePositive(pingMs) && pingMs < MAX_VALID_PING_MS &&
                fs.existsSync(staging);
            if (!validated) {
                options.log?.("warn", "rota ProtonVPN manual rejeitada", { servidor: requestedServer, codigoSaida: result.code, respostaJson: Boolean(json) });
                return { success: false, error: appVersionRejection(result) ?? safeDiagnosticDetail(json?.error || result.stderr || result.stdout || MANUAL_ROUTE_FAILURE_ERROR) };
            }
            if (options.signal?.aborted) throw abortError();
            fs.renameSync(staging, output);
            if (process.platform !== "win32") {
                try { fs.chmodSync(output, 0o600); } catch {}
            }
            commitIfUpdated?.();
            options.log?.("info", "rota ProtonVPN manual validada", { servidor: requestedServer, ping: pingMs });
            return {
                success: true,
                manual: true,
                server: requestedServer,
                country: typeof json?.country === "string" ? json.country : undefined,
                city: typeof json?.city === "string" ? json.city : undefined,
                tier: typeof json?.tier === "string" ? json.tier : undefined,
                load: Number.isFinite(Number(json?.load)) ? Number(json?.load) : undefined,
                score: Number.isFinite(Number(json?.score)) ? Number(json?.score) : undefined,
                pingMs,
                endpoint: typeof json?.endpoint === "string" ? json.endpoint : undefined,
                preflight: json?.preflight === "success" ? "success" : undefined,
                confFile: output,
                staged: true,
            };
        } catch (error) {
            if (error instanceof Error && error.name === "AbortError") throw error;
            options.log?.("error", "falha ao validar rota ProtonVPN manual", { erro: logError(error) });
            return { success: false, error: logError(error) };
        } finally {
            try { fs.rmSync(staging, { force: true }); } catch {}
            cleanupSessionTempFiles(dataDir);
        }
    };

    return withProtonSession(dataDir, session.availability, (tempFile, commitIfUpdated) => runProbe(tempFile, commitIfUpdated));
}

export async function runIsolatedSpeedSelection(
    args: string[],
    signal?: AbortSignal,
    onProgress?: (progress: ProtonOptimizationProgress) => void,
    log?: RunConfgenOptions["log"],
    runtimeDirectory?: string,
): Promise<ConfgenResult> {
    if (process.platform === "win32") {
        return runConfgen({ args, timeoutMs: 210_000, runtimeDirectory, signal, onProgress, log });
    }
    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "golive-plugin-speed-"));
    const executable = path.join(tempDir, "golive-speed-probe");
    try {
        fs.copyFileSync(findProtonConfgenExe(runtimeDirectory), executable);
        fs.chmodSync(executable, 0o700);
        return await runConfgen({ args, exePath: executable, timeoutMs: 210_000, runtimeDirectory, signal, onProgress, log });
    } finally {
        await fs.promises.rm(tempDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 }).catch(() => {});
    }
}

export function removeProtonSession(dataDir: string): boolean {
    cancelProtonLogin(dataDir);
    forgetProtonSession(dataDir);
    return deleteSessionArtifacts(dataDir);
}

export function cancelProtonLogin(dataDir: string): boolean {
    const key = dataDirKey(dataDir);
    protonLoginGenerations.set(key, (protonLoginGenerations.get(key) ?? 0) + 1);
    const active = activeProtonLogins.get(key);
    active?.abort();
    return Boolean(active);
}
