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

import { Dirent, readdirSync, readFileSync, writeFileSync } from "fs";
import { access, readFile } from "fs/promises";
import { dirname, join, sep } from "path";
import { normalize as posixNormalize, sep as posixSep } from "path/posix";
import { BigIntLiteral, createSourceFile, Identifier, isArrayLiteralExpression, isCallExpression, isExportAssignment, isIdentifier, isImportDeclaration, isObjectLiteralExpression, isPropertyAccessExpression, isPropertyAssignment, isSatisfiesExpression, isShorthandPropertyAssignment, isSpreadAssignment, isStringLiteral, isVariableStatement, NamedDeclaration, NodeArray, ObjectLiteralExpression, PropertyAssignment, ScriptTarget, StringLiteral, SyntaxKind, isNoSubstitutionTemplateLiteral } from "typescript";

import { getPluginTarget } from "./utils.mjs";
import { PluginTarget, PluginTargets } from "@utils/pluginTargets";

export interface Dev {
    name: string;
    id: string;
}

export interface Command {
    name: string;
    description: string;
}

export interface PluginData {
    id?: string;
    name: string;
    description: string;
    tags: string[];
    searchTerms: string[];
    authors: Dev[];
    dependencies: string[];
    hasPatches: boolean;
    hasCommands: boolean;
    commands: Command[];
    required: boolean;
    enabledByDefault: boolean;
    target?: PluginTarget;
    filePath: string;
    dirName: string;
    isModified: boolean;
    testcordModified?: boolean;
    aliases?: string[];
}

export const devs = {} as Record<string, Dev>;
export const equicordDevs = {} as Record<string, Dev>;
export const testcordDevs = {} as Record<string, Dev>;

export function getName(node: NamedDeclaration) {
    return node.name && isIdentifier(node.name) ? node.name.text : undefined;
}

export function hasName(node: NamedDeclaration, name: string) {
    return getName(node) === name;
}

export function getObjectProp(node: ObjectLiteralExpression, name: string) {
    const prop = node.properties.find(p => hasName(p, name));
    if (prop && isPropertyAssignment(prop)) return prop.initializer;
    return prop;
}

export function parseDevs() {
    const file = createSourceFile("constants.ts", readFileSync("src/utils/constants.ts", "utf8"), ScriptTarget.Latest);

    for (const child of file.getChildAt(0).getChildren()) {
        if (!isVariableStatement(child)) continue;

        const devsDeclaration = child.declarationList.declarations.find(d => hasName(d, "Devs"));
        if (!devsDeclaration?.initializer || !isCallExpression(devsDeclaration.initializer)) continue;

        const value = devsDeclaration.initializer.arguments[0];

        if (!isSatisfiesExpression(value) || !isObjectLiteralExpression(value.expression)) throw new Error("Failed to parse devs: not an object literal");

        for (const prop of value.expression.properties) {
            const name = (prop.name as Identifier).text;
            const value = isPropertyAssignment(prop) ? prop.initializer : prop;

            if (!isObjectLiteralExpression(value)) throw new Error(`Failed to parse devs: ${name} is not an object literal`);

            devs[name] = {
                name: (getObjectProp(value, "name") as StringLiteral).text,
                id: (getObjectProp(value, "id") as BigIntLiteral).text.slice(0, -1)
            };
        }

        return;
    }

    throw new Error("Could not find Devs constant");
}

export function parseEquicordDevs() {
    const file = createSourceFile("constants.ts", readFileSync("src/utils/constants.ts", "utf8"), ScriptTarget.Latest);

    for (const child of file.getChildAt(0).getChildren()) {
        if (!isVariableStatement(child)) continue;

        const devsDeclaration = child.declarationList.declarations.find(d => hasName(d, "EquicordDevs"));
        if (!devsDeclaration?.initializer || !isCallExpression(devsDeclaration.initializer)) continue;

        const value = devsDeclaration.initializer.arguments[0];

        if (!isSatisfiesExpression(value) || !isObjectLiteralExpression(value.expression)) throw new Error("Failed to parse EquicordDevs: not an object literal");

        for (const prop of value.expression.properties) {
            const name = (prop.name as Identifier).text;
            const value = isPropertyAssignment(prop) ? prop.initializer : prop;

            if (!isObjectLiteralExpression(value)) throw new Error(`Failed to parse EquicordDevs: ${name} is not an object literal`);

            equicordDevs[name] = {
                name: (getObjectProp(value, "name") as StringLiteral).text,
                id: (getObjectProp(value, "id") as BigIntLiteral).text.slice(0, -1)
            };
        }

        return;
    }

    throw new Error("Could not find EquicordDevs constant");
}

export function parseTestcordDevs() {
    const file = createSourceFile("constants.ts", readFileSync("src/utils/constants.ts", "utf8"), ScriptTarget.Latest);

    for (const child of file.getChildAt(0).getChildren()) {
        if (!isVariableStatement(child)) continue;

        const devsDeclaration = child.declarationList.declarations.find(d => hasName(d, "TestcordDevs"));
        if (!devsDeclaration?.initializer || !isCallExpression(devsDeclaration.initializer)) continue;

        const value = devsDeclaration.initializer.arguments[0];

        if (!isSatisfiesExpression(value) || !isObjectLiteralExpression(value.expression)) throw new Error("Failed to parse TestcordDevs: not an object literal");

        for (const prop of value.expression.properties) {
            const name = (prop.name as Identifier).text;
            const value = isPropertyAssignment(prop) ? prop.initializer : prop;

            if (!isObjectLiteralExpression(value)) throw new Error(`Failed to parse TestcordDevs: ${name} is not an object literal`);

            testcordDevs[name] = {
                name: (getObjectProp(value, "name") as StringLiteral).text,
                id: (getObjectProp(value, "id") as BigIntLiteral).text.slice(0, -1)
            };
        }

        return;
    }

    throw new Error("Could not find TestcordDevs constant");
}

export async function parseFile(fileName: string) {
    const file = createSourceFile(fileName, await readFile(fileName, "utf8"), ScriptTarget.Latest);

    const fail = (reason: string) => {
        return new Error(`Invalid plugin ${fileName}, because ${reason}`);
    };

    let pluginObj: ObjectLiteralExpression | null = null;

    for (const node of file.getChildAt(0).getChildren()) {
        if (!isExportAssignment(node)) continue;

        if (isCallExpression(node.expression)) {
            const call = node.expression;
            if (!isIdentifier(call.expression) || call.expression.text !== "definePlugin") continue;

            const arg = call.arguments[0];
            if (!isObjectLiteralExpression(arg)) throw fail("no object literal passed to definePlugin");

            pluginObj = arg;
            break;
        }

        if (!isIdentifier(node.expression)) continue;

        const exportName = node.expression.text;
        for (const child of file.getChildAt(0).getChildren()) {
            if (!isVariableStatement(child)) continue;

            const declaration = child.declarationList.declarations.find(d => hasName(d, exportName));
            if (!declaration?.initializer || !isCallExpression(declaration.initializer)) continue;
            if (!isIdentifier(declaration.initializer.expression) || declaration.initializer.expression.text !== "definePlugin") continue;

            const arg = declaration.initializer.arguments[0];
            if (!isObjectLiteralExpression(arg)) throw fail("no object literal passed to definePlugin");

            pluginObj = arg;
            break;
        }

        if (pluginObj) break;
    }

    if (!pluginObj) throw fail("no default export called 'definePlugin' found");

    const data = {
        hasPatches: false,
        hasCommands: false,
        enabledByDefault: false,
        required: false,
        isModified: false,
        testcordModified: false,
        tags: [] as string[],
        searchTerms: [] as string[],
    } as PluginData;

    for (const prop of pluginObj.properties) {
        if (!isSpreadAssignment(prop)) continue;
        let call = isCallExpression(prop.expression) ? prop.expression : undefined;
        if (!call && isIdentifier(prop.expression)) {
            const spreadName = prop.expression.text;
            for (const statement of file.statements) {
                if (!isVariableStatement(statement)) continue;
                const declaration = statement.declarationList.declarations.find(d => hasName(d, spreadName));
                if (declaration?.initializer && isCallExpression(declaration.initializer)) {
                    call = declaration.initializer;
                    break;
                }
            }
        }
        if (!call || !isIdentifier(call.expression) || call.expression.text !== "mergePluginFeatures") continue;
        const features = call.arguments[1];
        if (!features || !isArrayLiteralExpression(features)) throw fail("merged feature list is not an array literal");

        const members: PluginData[] = [];
        for (const feature of features.elements) {
            if (!isObjectLiteralExpression(feature)) throw fail("merged feature is not an object literal");
            const plugin = getObjectProp(feature, "plugin");
            const identifier = plugin && isShorthandPropertyAssignment(plugin) ? plugin.name : plugin;
            if (!identifier || !isIdentifier(identifier)) throw fail("merged feature plugin is not an imported identifier");

            const declaration = file.statements.find(statement => isImportDeclaration(statement)
                && statement.importClause?.name?.text === identifier.text);
            if (!declaration || !isImportDeclaration(declaration) || !isStringLiteral(declaration.moduleSpecifier)) {
                throw fail(`merged feature ${identifier.text} has no default import`);
            }

            const path = join(dirname(fileName), declaration.moduleSpecifier.text);
            let entry: string | undefined;
            for (const candidate of [`${path}.ts`, `${path}.tsx`, join(path, "index.ts"), join(path, "index.tsx")]) {
                try {
                    await access(candidate);
                    entry = candidate;
                    break;
                } catch {
                    continue;
                }
            }
            if (!entry) throw fail(`merged feature ${identifier.text} source was not found`);
            const [member] = await parseFile(entry);
            members.push(member);
        }

        data.authors = [...new Map(members.flatMap(member => member.authors).map(author => [author.id, author])).values()];
        data.tags = [...new Set(members.flatMap(member => member.tags))];
        data.searchTerms = members.map(member => member.name);
        data.dependencies = [...new Set(members.flatMap(member => member.dependencies ?? []))];
        data.hasPatches = members.some(member => member.hasPatches);
        data.hasCommands = members.some(member => member.hasCommands);
        data.commands = members.flatMap(member => member.commands ?? []);
        data.aliases = [...new Set(members.flatMap(member => [member.name, member.id ?? member.name]))];
    }

    for (const prop of pluginObj.properties) {
        const key = getName(prop);
        const value = isPropertyAssignment(prop) ? prop.initializer : prop;

        switch (key) {
            case "name":
            case "description":
                if (!isStringLiteral(value) && !isNoSubstitutionTemplateLiteral(value)) throw fail(`${key} is not a string literal`);
                data[key] = value.text;
                break;
            case "patches":
                data.hasPatches = true;
                break;
            case "commands":
                data.hasCommands = true;
                if (isArrayLiteralExpression(value)) {
                    data.commands = value.elements.map((e) => {
                        if (isObjectLiteralExpression(e)) {
                            const nameProperty = e.properties.find((p): p is PropertyAssignment =>
                                isPropertyAssignment(p) && isIdentifier(p.name) && p.name.escapedText === "name"
                            );
                            const descriptionProperty = e.properties.find((p): p is PropertyAssignment =>
                                isPropertyAssignment(p) && isIdentifier(p.name) && p.name.escapedText === "description"
                            );
                            if (!nameProperty || !descriptionProperty) throw fail("command missing required properties");
                            const name = isStringLiteral(nameProperty.initializer) ? nameProperty.initializer.text : "";
                            const description = isStringLiteral(descriptionProperty.initializer) ? descriptionProperty.initializer.text : "";
                            return { name, description };
                        } else if (isCallExpression(e) && isIdentifier(e.expression)) {
                            const [nameArg] = e.arguments;
                            if (!isStringLiteral(nameArg)) throw fail("first argument must be a string");
                            return { name: nameArg.text, description: "" };
                        } else if (e.kind === SyntaxKind.SpreadElement) {
                            return undefined;
                        }
                        throw fail("commands array contains invalid elements");
                    }).filter((c): c is { name: string; description: string; } => Boolean(c)) as Command[];
                } else if (isIdentifier(value)) {
                    data.commands = [];
                } else {
                    throw fail("commands is not an array literal or identifier");
                }
                break;
            case "authors":
                if (!isArrayLiteralExpression(value)) throw fail("authors is not an array literal");
                data.authors = value.elements.map(e => {
                    if (isPropertyAccessExpression(e)) {
                        const d = devs[getName(e)!] || equicordDevs[getName(e)!] || testcordDevs[getName(e)!];
                        if (!d) throw fail(`couldn't look up author ${getName(e)}`);
                        return d;
                    } else if (isObjectLiteralExpression(e)) {
                        const nameProp = e.properties.find(p => hasName(p, "name"));
                        const idProp = e.properties.find(p => hasName(p, "id"));
                        if (!nameProp || !idProp) throw fail("inline author object missing name or id");
                        const name = isPropertyAssignment(nameProp) ? nameProp.initializer : nameProp;
                        const id = isPropertyAssignment(idProp) ? idProp.initializer : idProp;
                        if (!isStringLiteral(name)) throw fail("inline author name is not a string literal");
                        if (!isStringLiteral(id) && id.kind !== SyntaxKind.BigIntLiteral) throw fail("inline author id is not a literal");
                        return {
                            name: name.text,
                            id: id.kind === SyntaxKind.BigIntLiteral ? (id as BigIntLiteral).text.slice(0, -1) : (id as StringLiteral).text
                        };
                    } else {
                        throw fail("authors array contains invalid element");
                    }
                });
                break;
            case "tags":
            case "searchTerms":
                if (!isArrayLiteralExpression(value)) throw fail(`${key} is not an array literal`);
                data[key] = value.elements.map(e => {
                    if (!isStringLiteral(e)) throw fail(`${key} array contains non-string literals`);
                    return e.text;
                });
                break;
            case "dependencies":
                if (!isArrayLiteralExpression(value)) throw fail("dependencies is not an array literal");
                const { elements } = value;
                if (elements.some(e => !isStringLiteral(e))) throw fail("dependencies array contains non-string elements");
                data.dependencies = (elements as NodeArray<StringLiteral>).map(e => e.text);
                break;
            case "id":
                if (!isStringLiteral(value) && !isNoSubstitutionTemplateLiteral(value)) throw fail("id is not a string literal");
                (data as any).id = (value as StringLiteral).text;
                break;
            case "aliases":
                if (!isArrayLiteralExpression(value)) throw fail("aliases is not an array literal");
                (data as any).aliases = value.elements.map(e => {
                    if (!isStringLiteral(e)) throw fail("aliases array contains non-string literals");
                    return (e as StringLiteral).text;
                });
                break;
            case "required":
            case "isModified":
            case "testcordModified":
            case "enabledByDefault":
                data[key] = value.kind === SyntaxKind.TrueKeyword;
                break;
        }
    }

    if (!data.name || !data.description || !data.authors) throw fail("name, description or authors are missing");
    if (data.aliases) data.aliases = data.aliases.filter(alias => alias !== data.name && alias !== data.id);
    if ((data as any).id && typeof (data as any).id !== "string") throw fail("id must be a string");

    const target = getPluginTarget(fileName);
    if (target) {
        if (!PluginTargets.includes(target as PluginTarget)) throw fail(`invalid target ${target}`);
        data.target = target as any;
    }

    data.filePath = posixNormalize(fileName)
        .split(sep)
        .join(posixSep)
        .replace(/\/index\.([jt]sx?)$/, "");

    data.dirName = posixNormalize(fileName)
        .split(sep)
        .join(posixSep)
        .replace(/\/index\.([jt]sx?)$/, "")
        .replace(/^src\/plugins\//, "")
        .replace(/^src\/equicordplugins\//, "")
        .replace(/^src\/testcordplugins\//, "");

    return [data] as const;
}

export async function getEntryPoint(dir: string, dirent: Dirent) {
    const base = join(dir, dirent.name);
    if (!dirent.isDirectory()) return /\.tsx?$/.test(dirent.name) ? base : null;

    for (const name of ["index.ts", "index.tsx"]) {
        const full = join(base, name);
        try {
            await access(full);
            return full;
        } catch { }
    }

    return null;
}

export function isPluginFile(dirent: { name: string; isDirectory?: () => boolean; }) {
    const { name } = dirent;
    if (name === "index.ts" || name === "index.tsx") return false;
    if (name.startsWith("_") || name.startsWith(".")) return false;
    if (typeof dirent.isDirectory === "function" && !dirent.isDirectory() && !/\.tsx?$/.test(name)) return false;
    return true;
}
