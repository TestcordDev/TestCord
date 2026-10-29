/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import gitHash from "~git-hash";
import gitRemote from "~git-remote";

import { normalizeGitRemoteToUrl } from "./repo";

export { gitHash, gitRemote };

export const gitHashShort = gitHash.slice(0, 9);
const repoUrl = normalizeGitRemoteToUrl(gitRemote);
export const VENCORD_USER_AGENT = `Equicord/${gitHash}${repoUrl ? ` (${repoUrl})` : ""}`;
export const VENCORD_USER_AGENT_HASHLESS = `Equicord${repoUrl ? ` (${repoUrl})` : ""}`;
