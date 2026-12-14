/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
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

import { classNameFactory } from "@utils/css";
import { filters, mapMangledModuleLazy } from "@webpack";

export const cl = classNameFactory("vc-shiki-");

interface ArboriumGrammar {
    highlightToHtml(content: string): { html: string; };
}

const arboriumLangResolver = /\.toLowerCase\(\);if\(!\i\.test\(\i\)\)return;if\(\i\.has\(\i\)\)return \i/;
export const arboriumLanguages: { resolveLang?: (lang: string) => string | undefined; } = mapMangledModuleLazy(arboriumLangResolver, {
    resolveLang: filters.byCode(arboriumLangResolver)
});
export const arboriumGrammars: { getGrammar?: (lang: string) => Promise<ArboriumGrammar | null>; } = mapMangledModuleLazy(".createSession();try{", {
    getGrammar: filters.byCode(/return null==\i&&/, /\i\.set\(\i/)
});
