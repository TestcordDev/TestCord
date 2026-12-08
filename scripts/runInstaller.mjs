/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import "./checkNodeVersion.js";

import { execFileSync } from "child_process";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

import { ensureInstaller } from "./installerDownload.mjs";

const BASE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const argStart = process.argv.indexOf("--");
const args = argStart === -1 ? [] : process.argv.slice(argStart + 1).filter(a => a !== "--");

try {
    // Non-injecting verification of the exact download/cache used by pnpm inject.
    if (args.includes("--installer-version")) {
        const installer = await ensureInstaller(BASE_DIR);
        console.log(`Installer executable: ${installer}`);
        execFileSync(installer, ["--version"], { stdio: "inherit" });
    } else if (process.platform === "darwin") {
        // Preserve the existing native macOS local-build injector.
        const { runMacInstaller } = await import("./macInstaller.mjs");
        await runMacInstaller(args, BASE_DIR);
    } else {
        const installer = await ensureInstaller(BASE_DIR);
        console.log(`Now running Installer: ${installer}`);
        // Testaller handles discovery, selectors and layout-safe patching itself.
        // Do not pre-delete archives or kill Discord processes from the launcher.
        execFileSync(installer, args, {
            stdio: "inherit",
            env: {
                ...process.env,
                TESTCORD_USER_DATA_DIR: BASE_DIR,
                TESTCORD_DIRECTORY: join(BASE_DIR, "dist/desktop"),
                TESTCORD_DEV_INSTALL: "1",
                EQUICORD_USER_DATA_DIR: BASE_DIR,
                EQUICORD_DIRECTORY: join(BASE_DIR, "dist/desktop"),
                EQUICORD_DEV_INSTALL: "1"
            }
        });
    }
} catch (error) {
    console.error(error.message || "Something went wrong. Please check the logs above.");
    process.exitCode = Number.isInteger(error.status) && error.status > 0 ? error.status : 1;
}
