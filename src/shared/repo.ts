/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type ForgeId = "gitlab" | "codeberg" | "github";

export const TESTCORD_REPO_URL = "https://git.testcord.dev/testcord-devs/testcord";
export const TESTCORD_API_BASE = "https://git.testcord.dev/api/v4/projects/testcord-devs%2Ftestcord";
export const TESTCORD_OG_BADGE_URL = "https://git.testcord.dev/testcord-devs/tbadges/-/raw/main/ogbadge.png";
export const TESTCORD_TBADGES_GITLAB_RAW_BASE = "https://git.testcord.dev/testcord-devs/tbadges/-/raw/main";

// New badge art on the GitLab tbadges repo: old filenames in stored badge
// payloads resolve to the refreshed images.
const TBADGES_ART_REMAP: Record<string, string> = {
    "adm.png": "admnew.png",
    "owner.png": "ownnew.png",
    "dev.png": "devnew.png"
};

export const UPDATER_BRANCHES = ["main", "dev", "dev2", "x2b"] as const;
export type UpdaterBranch = (typeof UPDATER_BRANCHES)[number];

export function resolveDefaultUpdaterBranch(branch?: string | null): UpdaterBranch {
    return branch && (UPDATER_BRANCHES as readonly string[]).includes(branch)
        ? branch as UpdaterBranch
        : "main";
}

export interface ForgeConfig {
    id: ForgeId;
    name: string;
    host: string;
    repoSlug: string;
    repoUrl: string;
    gitCloneUrl: string;
    apiBase: string;
    rawBase: string;
    tbadgesRepoSlug: string;
    tbadgesRepoUrl: string;
    tbadgesGitCloneUrl: string;
    tbadgesApiBase: string;
    tbadgesRawBase: string;
    tesktopUrl: string;
    installerRepoUrl: string;
    releaseDownloadBase: string;
    releaseApiLatest: string;
    releaseApiTagLatest: string;
    treePathPrefix: string;
}

export const FORGES: Record<ForgeId, ForgeConfig> = {
    gitlab: {
        id: "gitlab",
        name: "GitLab",
        host: "git.testcord.dev",
        repoSlug: "testcord-devs/testcord",
        repoUrl: TESTCORD_REPO_URL,
        gitCloneUrl: `${TESTCORD_REPO_URL}.git`,
        apiBase: TESTCORD_API_BASE,
        rawBase: `${TESTCORD_REPO_URL}/-/raw/dev2`,
        tbadgesRepoSlug: "testcord-devs/tbadges",
        tbadgesRepoUrl: "https://git.testcord.dev/testcord-devs/tbadges",
        tbadgesGitCloneUrl: "https://git.testcord.dev/testcord-devs/tbadges.git",
        tbadgesApiBase: "https://git.testcord.dev/api/v4/projects/testcord-devs%2Ftbadges",
        tbadgesRawBase: "https://git.testcord.dev/testcord-devs/tbadges/-/raw/main",
        tesktopUrl: "https://git.testcord.dev/testcord-devs/Tesktop",
        installerRepoUrl: "https://git.testcord.dev/testcord-devs/Testcordinstaller",
        releaseDownloadBase: "https://git.testcord.dev/testcord-devs/testcord-builds/-/raw/latest/",
        releaseApiLatest: `${TESTCORD_API_BASE}/releases/permalink/latest`,
        releaseApiTagLatest: `${TESTCORD_API_BASE}/releases/latest`,
        treePathPrefix: "-/tree/main"
    },
    codeberg: {
        id: "codeberg",
        name: "Codeberg",
        host: "codeberg.org",
        repoSlug: "Testcord/TestCord",
        repoUrl: "https://codeberg.org/Testcord/TestCord",
        gitCloneUrl: "https://codeberg.org/Testcord/TestCord.git",
        apiBase: "https://codeberg.org/api/v1/repos/Testcord/TestCord",
        rawBase: "https://codeberg.org/api/v1/repos/Testcord/TestCord/raw/dev2",
        tbadgesRepoSlug: "Testcord/tbadges",
        tbadgesRepoUrl: "https://codeberg.org/Testcord/tbadges",
        tbadgesGitCloneUrl: "https://codeberg.org/Testcord/tbadges.git",
        tbadgesApiBase: "https://codeberg.org/api/v1/repos/Testcord/tbadges",
        tbadgesRawBase: "https://codeberg.org/api/v1/repos/Testcord/tbadges/raw",
        tesktopUrl: "https://codeberg.org/Testcord/Tesktop",
        installerRepoUrl: "https://codeberg.org/Testcord/Testcordinstaller",
        releaseDownloadBase: "https://codeberg.org/Testcord/TestCord/releases/download/latest/",
        releaseApiLatest: "https://codeberg.org/api/v1/repos/Testcord/TestCord/releases/latest",
        releaseApiTagLatest: "https://codeberg.org/api/v1/repos/Testcord/TestCord/releases/tags/latest",
        treePathPrefix: "src/branch/main"
    },
    github: {
        id: "github",
        name: "GitHub",
        host: "github.com",
        repoSlug: "TestcordDev/TestCord",
        repoUrl: "https://github.com/TestcordDev/TestCord",
        gitCloneUrl: "https://github.com/TestcordDev/Testcord.git",
        apiBase: "https://api.github.com/repos/TestcordDev/TestCord",
        rawBase: "https://raw.githubusercontent.com/TestcordDev/TestCord/main",
        tbadgesRepoSlug: "testcord-devs/tbadges",
        tbadgesRepoUrl: "https://git.testcord.dev/testcord-devs/tbadges",
        tbadgesGitCloneUrl: "https://git.testcord.dev/testcord-devs/tbadges.git",
        tbadgesApiBase: "https://git.testcord.dev/api/v4/projects/testcord-devs%2Ftbadges",
        tbadgesRawBase: "https://git.testcord.dev/testcord-devs/tbadges/-/raw/main",
        tesktopUrl: "https://github.com/TestcordDev/Testktop",
        installerRepoUrl: "https://github.com/TestcordDev/Testcordinstaller",
        releaseDownloadBase: "https://github.com/TestcordDev/TestCord/releases/latest/download/",
        releaseApiLatest: "https://api.github.com/repos/TestcordDev/TestCord/releases/latest",
        releaseApiTagLatest: "https://api.github.com/repos/TestcordDev/TestCord/releases/tags/latest",
        treePathPrefix: "tree/main"
    }
};

export const FORGE_ORDER: readonly ForgeId[] = ["gitlab", "codeberg", "github"];

export const ORDERED_FORGES: readonly ForgeConfig[] = FORGE_ORDER.map(id => FORGES[id]);
export const PRIMARY_FORGE: ForgeConfig = ORDERED_FORGES[0];
export const FALLBACK_FORGE: ForgeConfig = ORDERED_FORGES[1];

const OFFICIAL_SLUGS = new Set([
    "testcord/testcord",
    "testcorddev/testcord",
    "testcord-devs/testcord"
]);

function cleanRemoteString(remote: string): string {
    return remote
        .trim()
        .replace(/^git\+/, "")
        .replace(/^ssh:\/\/git@([^/]+)\//, "https://$1/")
        .replace(/^git@([^:]+):/, "https://$1/")
        .replace(/\.git$/, "")
        .replace(/\/+$/, "");
}

export function extractRepoSlug(remote?: string | null): string | null {
    if (!remote) return null;
    const cleaned = cleanRemoteString(remote);
    if (!cleaned) return null;

    if (cleaned.startsWith("http://") || cleaned.startsWith("https://")) {
        try {
            const url = new URL(cleaned);
            const parts = url.pathname.split("/").filter(Boolean);
            if (parts.length >= 2) return `${parts[0]}/${parts[1]}`;
        } catch {
            return null;
        }
    }

    const parts = cleaned.split("/").filter(Boolean);
    if (parts.length === 2) return `${parts[0]}/${parts[1]}`;
    return null;
}

export function isOfficialTestcordRepo(remote?: string | null): boolean {
    if (!remote) return true;
    const slug = extractRepoSlug(remote);
    if (!slug) return false;
    return OFFICIAL_SLUGS.has(slug.toLowerCase());
}

export function normalizeGitRemoteToUrl(remote?: string | null): string {
    if (!remote || isOfficialTestcordRepo(remote)) return TESTCORD_REPO_URL;

    const cleaned = cleanRemoteString(remote);
    if (cleaned.startsWith("http://") || cleaned.startsWith("https://")) {
        return cleaned;
    }

    return `https://${PRIMARY_FORGE.host}/${cleaned.replace(/^\/+/, "")}`;
}

function isGitLabUrl(url: string): boolean {
    return url.includes("git.testcord.dev") || url.includes("gitlab.");
}

export function getRepoCommitUrl(hash: string, remote?: string | null): string {
    const base = normalizeGitRemoteToUrl(remote);
    return isGitLabUrl(base) ? `${base}/-/commit/${hash}` : `${base}/commit/${hash}`;
}

export function getRepoSourceUrl(folderPath: string, remote?: string | null): string {
    const base = normalizeGitRemoteToUrl(remote);
    const cleanPath = folderPath.replace(/^\/+/, "");
    if ((base === TESTCORD_REPO_URL || base === `https://${FORGES.gitlab.host}/testcord`) && /^src\/(?:testcord|equicord)?plugins\//.test(cleanPath)) {
        return `${FORGES.github.repoUrl}/${FORGES.github.treePathPrefix}/${cleanPath}`;
    }
    const prefix = isGitLabUrl(base)
        ? FORGES.gitlab.treePathPrefix
        : base.includes("codeberg.org")
            ? FORGES.codeberg.treePathPrefix
            : FORGES.github.treePathPrefix;
    return `${base}/${prefix}/${cleanPath}`;
}

export function getRepoIssuesUrl(remote?: string | null): string {
    const base = normalizeGitRemoteToUrl(remote);
    return isGitLabUrl(base) ? `${base}/-/issues` : `${base}/issues`;
}

export function getRepoNewIssueUrl(params?: URLSearchParams | string, remote?: string | null): string {
    const base = normalizeGitRemoteToUrl(remote);
    const query = params ? (typeof params === "string" ? params : params.toString()) : "";
    const path = isGitLabUrl(base) ? "-/issues/new" : "issues/new";
    return `${base}/${path}${query ? `?${query}` : ""}`;
}

export function getRawAssetUrls(relativePath: string): string[] {
    const cleanPath = relativePath.replace(/^\/+/, "");
    return ORDERED_FORGES.map(f => `${f.rawBase}/${cleanPath}`);
}

export function getTbadgesRawUrls(relativePath: string, preferredRawBase?: string): string[] {
    const cleanPath = relativePath.replace(/^\/+/, "");
    const artPath = TBADGES_ART_REMAP[cleanPath] ?? cleanPath;
    if (artPath === "ogbadge.png") return [TESTCORD_OG_BADGE_URL];
    const bases = [
        ...(preferredRawBase ? [preferredRawBase] : []),
        TESTCORD_TBADGES_GITLAB_RAW_BASE,
        ...ORDERED_FORGES.map(f => f.tbadgesRawBase),
    ];
    return [...new Set(bases)].map(base => `${base.replace(/\/+$/, "")}/${artPath}`);
}

const TBADGES_URL_REGEX = /^https?:\/\/(?:git\.testcord\.dev\/testcord-devs\/tbadges\/-\/(?:raw|blob)\/main|raw\.githubusercontent\.com\/(?:TestcordDev|Testcord|x2b1)\/tbadges\/(?:refs\/heads\/)?main|github\.com\/(?:TestcordDev|Testcord|x2b1)\/tbadges\/(?:raw|blob)\/(?:refs\/heads\/)?main|codeberg\.org\/(?:Testcord|TestcordDev|x2b1)\/tbadges\/(?:raw|src)\/branch\/main|codeberg\.org\/api\/v1\/repos\/(?:Testcord|TestcordDev|x2b1)\/tbadges\/raw)\/(.+)$/i;

export function extractTbadgesPath(badgeUrlOrFile: string): string | null {
    if (!badgeUrlOrFile) return null;
    if (!badgeUrlOrFile.startsWith("http://") && !badgeUrlOrFile.startsWith("https://")) {
        return badgeUrlOrFile.replace(/^\/+/, "");
    }
    const match = TBADGES_URL_REGEX.exec(badgeUrlOrFile);
    return match?.[1] ? match[1].replace(/^\/+/, "") : null;
}

export function getTbadgesAssetUrls(badgeUrlOrFile: string, preferredRawBase?: string): string[] {
    if (!badgeUrlOrFile) return [];
    const relativePath = extractTbadgesPath(badgeUrlOrFile);
    if (relativePath) {
        return getTbadgesRawUrls(relativePath, preferredRawBase);
    }
    return [badgeUrlOrFile];
}
