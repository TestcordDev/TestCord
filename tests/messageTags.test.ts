/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

interface TagMenu {
    props: {
        children: Array<{
            props: {
                label: string;
                checked: boolean;
                action(event: { stopPropagation(): void; }): void;
            };
        }>;
    };
}

test("message tag checkmarks and chips update while saves are pending", async () => {
    const message = { id: "message", channel_id: "channel", content: "Example", author: { username: "User" } };
    const module = {
        exports: {} as {
            default: {
                start(): Promise<void>;
                contextMenus: { message(children: TagMenu[], props: { message: typeof message; }): void; };
            };
        }
    };
    const save = Promise.withResolvers<void>();
    const updates: string[][] = [];
    const rerenders: string[] = [];
    let savedTags: string[] | undefined;
    let children: TagMenu[] = [];
    function renderMenu() {
        children = [];
        module.exports.default.contextMenus.message(children, { message });
    }
    const mocks: Record<string, unknown> = {
        "@api/ContextMenu": { findGroupChildrenByChildId: () => null, refreshContextMenus: renderMenu },
        "@api/DataStore": {
            get: async () => undefined,
            set: async (_key: string, value: Record<string, { tags: string[]; }>) => {
                const tags = structuredClone(value[message.id]?.tags ?? []);
                await save.promise;
                savedTags = tags;
            }
        },
        "@api/MessageAccessories": { rerenderMessageAccessories: (id: string) => rerenders.push(id) },
        "@api/MessageUpdater": { updateMessage: (...ids: string[]) => updates.push(ids) },
        "@components/ErrorBoundary": { wrap: (component: unknown) => component },
        "@components/Flex": {},
        "@utils/constants": { TestcordDevs: {} },
        "@utils/Logger": { Logger: class {} },
        "@utils/modal": {},
        "@utils/types": (plugin: unknown) => plugin,
        "@webpack/common": {
            Menu: { MenuItem: "item", MenuCheckboxItem: "checkbox" },
            React: { createElement: (type: string, props: object, children: unknown) => ({ type, props: { ...props, children } }) }
        }
    };
    const source = readFileSync(new URL("../src/testcordplugins/MessageTags/index.tsx", import.meta.url), "utf8");
    runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsxFactory: "React.createElement" }).code, {
        module,
        require(id: string) {
            assert.ok(id in mocks, `Unexpected import ${id}`);
            return mocks[id];
        }
    });
    await module.exports.default.start();
    renderMenu();

    function checkbox(label: string) {
        const row = children[0].props.children.find(row => row.props.label === label);
        assert.ok(row);
        return row.props;
    }

    assert.equal(checkbox("TODO").checked, false);
    const stopPropagation = test.mock.fn();
    checkbox("TODO").action({ stopPropagation });
    assert.equal(checkbox("TODO").checked, true);
    checkbox("Important").action({ stopPropagation });
    assert.equal(checkbox("Important").checked, true);
    checkbox("TODO").action({ stopPropagation });
    assert.equal(checkbox("TODO").checked, false);
    assert.equal(checkbox("Important").checked, true);
    assert.equal(stopPropagation.mock.callCount(), 3);
    assert.deepEqual(updates, Array.from({ length: 3 }, () => [message.channel_id, message.id]));
    assert.deepEqual(rerenders, [message.id, message.id, message.id]);
    assert.equal(savedTags, undefined);

    save.resolve();
    await save.promise;
    assert.deepEqual(savedTags, ["Important"]);
});
