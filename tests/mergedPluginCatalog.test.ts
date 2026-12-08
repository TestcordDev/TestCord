/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { parseDevs, parseEquicordDevs, parseFile, parseTestcordDevs } from "../scripts/utils.ts";

parseDevs();
parseEquicordDevs();
parseTestcordDevs();

const groups = [
    { folder: "webcamStartNotifier", extension: "ts", name: "WebcamStartNotifier", aliases: ["VideoStartNotifier"], oldFolders: ["videoStartNotifier"] },
    { folder: "AutoReact", extension: "tsx", name: "AutoReact", aliases: ["AutoChannelReact"], oldFolders: ["autoChannelReact"] },
    { folder: "muteunmuteservers", extension: "tsx", name: "MuteUnmuteServers", aliases: ["MuteAllServers"], oldFolders: ["muteAllServers"] },
    { folder: "AntilogPremium", extension: "tsx", name: "AntilogPremium", aliases: ["SilentDelete"], oldFolders: ["SilentDelete"] },
    { folder: "autoDeleter", extension: "tsx", name: "AutoDeleter", aliases: ["TimeDelete", "timeDelete", "TimeAlog", "timeAlog", "AutoDeleteDMs"], oldFolders: ["timeDelete", "timeAlog", "autoDeleteDms"] },
    { folder: "voiceGuard", extension: "tsx", name: "VoiceGuard", aliases: ["AntiDisconnect", "AntiMoveDeco", "AutoUnmute"], oldFolders: ["antiDeco", "antiMoveDeco", "autoUnmute"] },
    { folder: "exporterEnhanced", extension: "tsx", name: "ExporterEnhanced", aliases: ["Exporter", "ExportDM"], oldFolders: ["exporter", "exportDM"] },
    { folder: "vc-followUser", extension: "tsx", name: "FollowUser", aliases: ["FollowVoiceUser-Extand"], oldFolders: ["followVoiceUser-advanced"] },
    { folder: "ReactionTracker", extension: "tsx", name: "ReactionTracker", aliases: ["ReactionLogger"], oldFolders: ["ReactionLogger"] },
    { folder: "RoundedVcPfp", extension: "tsx", name: "RoundedVCPFP", aliases: ["FullVCPFP"], oldFolders: [] },
    { folder: "DisplayServersAsChannels", extension: "tsx", name: "DisplayServersAsChannels", aliases: ["ServerLabels"], oldFolders: [] }
];

const warningSource = readFileSync("src/utils/pluginWarnings.ts", "utf8");
const registry = warningSource.match(/LEGACY_PLUGINS: string\[\] = \[([\s\S]*?)\];/)?.[1] ?? "";
const replacements = warningSource.match(/LEGACY_REPLACEMENTS: Record<string, string> = \{([\s\S]*?)\};/)?.[1] ?? "";
const normalize = (name: string) => name.toLowerCase().replace(/[\s\-_]/g, "");
const legacyNames = new Set([
    ...[...registry.matchAll(/"([^"]+)"/g)].map(match => normalize(match[1])),
    ...[...replacements.matchAll(/"([^"]+)"\s*:/g)].map(match => normalize(match[1]))
]);

for (const group of groups) {
    test(`${group.name} retains original metadata and retires only non-legacy entry points`, async () => {
        const [data] = await parseFile(`src/testcordplugins/${group.folder}/index.${group.extension}`);
        assert.equal(data.name, group.name);
        assert.ok(data.authors.length > 0);
        assert.deepEqual(new Set(data.aliases), new Set(group.aliases));
        assert.equal(legacyNames.has(normalize(data.name)), false);
        assert.equal(data.tags.includes("legacy"), false);
        for (const alias of data.aliases ?? []) assert.equal(legacyNames.has(normalize(alias)), false, `${alias} must remain untouched if legacy`);
        for (const folder of group.oldFolders) {
            assert.equal(existsSync(`src/testcordplugins/${folder}/index.ts`), false);
            assert.equal(existsSync(`src/testcordplugins/${folder}/index.tsx`), false);
        }
    });
}

test("All three excluded uploaders and known legacy plugins retain their entry points", () => {
    for (const folder of ["bigFileUpload", "BigFileUploadEnhanced", "bypassUpload", "NitroSniper", "fakeMuteDeafen", "FakeAccounts", "fakeUserProfile", "forcemono"]) {
        assert.equal(existsSync(`src/testcordplugins/${folder}/index.tsx`), true, folder);
    }
});

test("FullVCPFP is now internal to RoundedVCPFP instead of a second Equicord plugin", () => {
    assert.equal(existsSync("src/equicordplugins/fullVcPfp/index.tsx"), false);
    assert.equal(existsSync("src/testcordplugins/RoundedVcPfp/full.tsx"), true);
    assert.equal(existsSync("src/testcordplugins/RoundedVcPfp/full.css"), true);
});
