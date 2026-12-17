/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import ts from "typescript";

import { canonicalizeMatch, canonicalizeReplace, wrapFactorySource } from "../src/utils/patches";
import type { Patch } from "../src/utils/types";

// Unmodified captured Canary factory 963307, including its cache, row builder and handlers.
const factory = '963307(e,t,n){"use strict";n(321073);var i,r=n(435558),a=n.n(r),s=n(181370),l=n.n(s),o=n(136722),d=n(855986),c=n(73153),u=n(343446),_=n(488926),E=n(616356),A=n(46653),f=n(734057),h=n(498642),I=n(696451),p=n(317525),m=n(71393),g=n(290863),T=n(894768),S=n(287809),N=n(652215),C=n(146587);let O="everyone";var R=((i={}).GROUP="GROUP",i.MEMBER="MEMBER",i.CONTENT_INVENTORY="CONTENT_INVENTORY",i.CONTENT_INVENTORY_GROUP="CONTENT_INVENTORY_GROUP",i.HIDDEN_CONTENT_INVENTORY="HIDDEN_CONTENT_INVENTORY",i.CONTENT_INVENTORY_LEADERBOARD="CONTENT_INVENTORY_LEADERBOARD",i);function y(e,t,n,i){switch(t){case N.clD.ONLINE:case N.clD.OFFLINE:case N.clD.UNKNOWN:return{type:"GROUP",key:t,id:t,get title(){switch(t){case N.clD.ONLINE:return C.intl.string(C.t.WbGtnH);case N.clD.OFFLINE:return C.intl.string(C.t.Vv0abJ);default:return C.intl.string(C.t["UQMV/E"])}},count:n,index:i};default:let r=m.A.getGuild(e),a=null!=r?p.A.getRole(r.id,t):null;return{type:"GROUP",key:t,id:t,title:null!=a?a.name:"",count:n,index:i}}}function L(e,t,n){let i=n===A.default.getId(),r=g.A.isMobileOnline(n),a=g.A.isVROnline(n),s=i?T.A.getStatus():g.A.getStatus(n,e),l=i?T.A.getActivities():g.A.getActivities(n,e),o=E.A.getStreamForUser(n,e),d=S.default.getUser(n);return null==d?null:{type:"MEMBER",...I.Ay.getMember(e,n),user:d,status:s,activities:l,applicationStream:o,isOwner:t===n,isMobileOnline:r,isVROnline:a}}function b(e){var t;let n=f.A.getChannel(e);return null==n?O:null==n.memberListId?(t=n,_.Ib(N.xBc.VIEW_CHANNEL,t)?O:l().v3(a()(t.permissionOverwrites).reduce((e,t)=>{let{id:n,allow:i,deny:r}=t;return o.zy(i,N.xBc.VIEW_CHANNEL)?e.push(`allow:${n}`):o.zy(r,N.xBc.VIEW_CHANNEL)&&e.push(`deny:${n}`),e},[]).sort().join(",")).toString()):n.memberListId}class D{guildId;listId;ownerId;rows=[];groups=[];members={};version=0;constructor(e,t){this.guildId=e,this.listId=t,this.updateOwnerId()}updateOwnerId(){let e=m.A.getGuild(this.guildId);if(null==e)return!1;let t=_.wT(e);return this.ownerId!==t&&(this.ownerId=t,!0)}setGroups(e){let t=0;this.groups=e.map(e=>{let n=t,i=Math.max(0,e.count??0);return t+=i+1,y(this.guildId,e.id,i,n)}),this.rows.length=t}sync(e,t){let[n]=e;t.forEach((e,t)=>this.update(n+t,e))}invalidate(e){let[t,n]=e;for(let e=t;e<=n;e++){let t=this.rows[e];if(null==t)break;delete this.rows[e],"MEMBER"===t.type&&delete this.members[t.user.id]}this.version++}insert(e,t){let{group:n,member:i}=t;if(null!=n)this.rows.splice(e,0,y(this.guildId,n.id,n.count));else if(null!=i){let t=L(this.guildId,this.ownerId,i.user.id);if(null==t)return;this.rows.splice(e,0,t),this.members[i.user.id]=t}this.version++}update(e,t){let{group:n,member:i}=t,r=this.rows[e];if(null!=r&&"MEMBER"===r.type&&delete this.members[r.user.id],null!=n)this.rows[e]=y(this.guildId,n.id,n.count);else if(null!=i){let t=L(this.guildId,this.ownerId,i.user.id);if(null==t)return;this.rows[e]=t,this.members[i.user.id]=t}this.version++}delete(e){let t=this.rows[e];null!=t&&("MEMBER"===t.type&&delete this.members[t.user.id],this.rows.splice(e,1),this.version++)}rebuildMember(e){let t=this.members[e];null!=t&&(Object.assign(t,L(this.guildId,this.ownerId,e)),this.version++)}rebuildMembers(){let e=Object.keys(this.members);for(let t=0;t<e.length;t++){let n=e[t];this.rebuildMember(n)}}rebuildGroup(e){let t=this.groups.findIndex(t=>t.id===e),n=this.groups[t];null!=n&&(this.groups.splice(t,1,y(this.guildId,e,n.count,n.index)),this.version++)}}let v=new class{_guildLists={};get(e,t){let n=this._guildLists[e];null==n&&(n=this._guildLists[e]={});let i=n[t];return null==i&&((i=new D(e,t)).setGroups([{id:N.clD.UNKNOWN,count:0}]),n[t]=i),i}forEach(e,t){if(null==e)a().forEach(this._guildLists,e=>{a().forEach(e,t)});else{let n=this._guildLists[e];null!=n&&a().forEach(n,t)}}delete(e){delete this._guildLists[e]}reset(){this._guildLists={}}};function P(){v.reset()}let M=[];function U(){let e=E.A.getAllApplicationStreams(),t=M.concat(e);M=e,t.forEach(e=>{v.forEach(null,t=>t.rebuildMember(e.ownerId))})}function w(){let e=A.default.getId();v.forEach(null,t=>t.rebuildMember(e))}class G extends d.Ay.Store{static displayName="ChannelMemberStore";initialize(){this.waitFor(S.default,m.A,p.A,f.A,I.Ay,g.A,T.A,A.default,h.A,E.A,u.A),this.syncWith([T.A],w),this.syncWith([E.A],U)}getProps(e,t){let n=v.get(e,b(t));return{listId:`${n.guildId}:${n.listId}`,groups:n.groups,rows:n.rows,version:n.version}}getRows(e,t){return v.get(e,b(t)).rows}}let x=new G(c.h,{CONNECTION_OPEN:P,OVERLAY_INITIALIZE:P,GUILD_MEMBER_LIST_UPDATE:function(e){let t=v.get(e.guildId,e.id);e.ops.forEach(e=>{switch(e.op){case"SYNC":t.sync(e.range,e.items);break;case"INVALIDATE":t.invalidate(e.range);break;case"INSERT":t.insert(e.index,e.item);break;case"UPDATE":t.update(e.index,e.item);break;case"DELETE":t.delete(e.index)}}),t.setGroups(e.groups)},GUILD_UPDATE:function(e){let{guild:t}=e;v.forEach(t.id,e=>{e.updateOwnerId()&&e.rebuildMembers()})},GUILD_DELETE:function(e){let{guild:t}=e;v.delete(t.id)},GUILD_ROLE_UPDATE:function(e){let{guildId:t,role:n}=e;v.forEach(t,e=>{e.rebuildGroup(n.id),e.rebuildMembers()})},GUILD_MEMBER_UPDATE:function(e){let{guildId:t,user:n}=e;v.forEach(t,e=>e.rebuildMember(n.id))},CHANNEL_UPDATES:function(){return!0}});n.d(t,{},{Ay:x,QP:O,S9:R})}';

interface Update { guildId?: string | null; user: { id: string }; status: string; }
interface Row { user: { id: string }; status: string; activities: unknown[]; }
interface Props { rows: Row[]; version: number; }
interface Store { getProps(guildId: string, channelId: string): Props; getRows(guildId: string, channelId: string): Row[]; }
type Event = { type: string; updates?: Update[] } & Record<string, unknown>;
type Handler = (event: Event) => boolean | void;
interface ExternalStore { handle?: Handler; }
interface CachedList { guildId: string; listId: string; members: Record<string, Row>; rebuildMember(userId: string): void; }
interface Lists { forEach(guildId: string | null, callback: (list: CachedList) => void): void; }

const pluginFile = readFileSync(new URL("../src/plugins/_core/fixMemberPresence.ts", import.meta.url), "utf8");
const module = { exports: {} as { default: { required: boolean; patches: Patch[]; updateMembers: (...args: unknown[]) => boolean } } };
vm.runInNewContext(ts.transpileModule(pluginFile, { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: false } }).outputText, {
    module, exports: module.exports,
    require(id: string) {
        if (id === "@utils/constants") return { Devs: { Ven: {} } };
        if (id === "@utils/types") return { default: (plugin: unknown) => plugin };
        throw new Error(`Unexpected plugin import: ${id}`);
    }
});
const plugin = module.exports.default;

function apply(source: string) {
    for (const patch of plugin.patches) {
        const find = canonicalizeMatch(patch.find);
        assert.ok(typeof find === "string" ? source.includes(find) : find.test(source));
        for (const replacement of [patch.replacement].flat()) {
            const match = canonicalizeMatch(replacement.match);
            const replace = canonicalizeReplace(replacement.replace, "plugin");
            assert.ok(typeof match !== "string" && typeof replace === "string");
            assert.equal([...source.matchAll(new RegExp(match.source, "g"))].length, 1);
            const patched = source.replace(match, replace);
            assert.notEqual(patched, source);
            source = patched;
        }
    }
    assert.doesNotThrow(() => new vm.Script(wrapFactorySource(source)));
    return source;
}

function loadStore(patched = true) {
    const statuses = new Map<string, string>();
    const order: string[] = [];
    const builds: string[] = [];
    const visits: string[] = [];
    const listeners: Array<() => void> = [];
    const activities: unknown[] = [];
    const presence = {
        handle(event: Event) {
            if (event.type !== "PRESENCE_UPDATES") return;
            order.push("presence");
            for (const update of event.updates ?? []) statuses.set(`${update.guildId ?? "global"}:${update.user.id}`, update.status);
        },
        getStatus: (id: string, guildId: string) => statuses.get(`${guildId}:${id}`) ?? statuses.get(`global:${id}`) ?? "offline",
        getActivities: () => activities,
        isMobileOnline: () => false,
        isVROnline: () => false,
    };
    const selfPresence = { getStatus: () => "idle", getActivities: () => activities };
    let memberStore: Store & { handlers: Record<string, Handler>; dependencies: ExternalStore[] };
    class FluxStore {
        dependencies: ExternalStore[] = [];
        constructor(_dispatcher: unknown, public handlers: Record<string, Handler>) {}
        waitFor(...stores: ExternalStore[]) { this.dependencies = stores; }
        syncWith() {}
    }
    const dependencies: Record<number, unknown> = {
        321073: {}, 435558: {}, 181370: {}, 136722: {},
        855986: { Ay: { Store: FluxStore } }, 73153: { h: {} }, 343446: { A: {} },
        488926: { wT: () => "owner" },
        616356: { A: { getStreamForUser: () => null } },
        46653: { default: { getId: () => "me" } },
        734057: { A: { getChannel: (listId: string) => ({ memberListId: listId }) } },
        498642: { A: {} },
        696451: { Ay: { getMember: (guild: string, user: string) => { builds.push(`${guild}:${user}`); return {}; } } },
        317525: { A: {} }, 71393: { A: { getGuild: () => ({}) } },
        290863: { A: presence }, 894768: { A: selfPresence },
        287809: { default: { getUser: (id: string) => ({ id }) } },
        652215: { clD: { ONLINE: "online", OFFLINE: "offline", UNKNOWN: "unknown" } }, 146587: {},
    };
    const requireModule = (id: number) => { assert.ok(id in dependencies, `Unexpected dependency: ${id}`); return dependencies[id]; };
    requireModule.n = () => () => ({ forEach: (object: Record<string, unknown>, callback: (value: unknown) => void) => Object.values(object).forEach(callback) });
    requireModule.d = (target: Record<string, unknown>, _getters: unknown, values: Record<string, unknown>) => Object.assign(target, values);
    const exports: Record<string, unknown> = {};
    const runtimePlugin = { ...plugin, updateMembers(lists: Lists, event: Event) {
        return plugin.updateMembers({ forEach(guildId: string | null, callback: (list: CachedList) => void) {
            lists.forEach(guildId, list => {
                visits.push(`${list.guildId}:${list.listId}`);
                callback(list);
            });
        } }, event);
    } };
    vm.runInNewContext(wrapFactorySource(patched ? apply(factory) : factory), { plugin: runtimePlugin })({}, exports, requireModule);
    memberStore = exports.Ay as typeof memberStore;
    (memberStore as typeof memberStore & { initialize(): void }).initialize();
    const dispatch = (event: Event) => {
        // Start with the member store, as if it registered before PresenceStore.
        for (const dependency of memberStore.dependencies) dependency.handle?.(event);
        const handler = memberStore.handlers[event.type];
        if (handler) {
            order.push("member");
            if (handler(event) !== false) for (const listener of listeners) listener();
        }
    };
    const seed = (guildId: string, listId: string, ids: string[]) => dispatch({
        type: "GUILD_MEMBER_LIST_UPDATE", guildId, id: listId,
        ops: [{ op: "SYNC", range: [0, ids.length - 1], items: ids.map(id => ({ member: { user: { id } } })) }],
        groups: [{ id: "online", count: ids.length - 1 }]
    });
    const render = (guild: string, list: string) => {
        let version = -1;
        const view = { offline: [] as boolean[], renders: 0 };
        const listener = () => {
            const props = memberStore.getProps(guild, list);
            if (version === props.version) return;
            version = props.version;
            view.renders++;
            view.offline = Array.from(props.rows, row => row.status === "offline");
        };
        listeners.push(listener);
        listener();
        return view;
    };
    const reset = () => { builds.length = visits.length = order.length = 0; };
    return { store: memberStore, seed, dispatch, render, builds, visits, order, reset, activities, presence };
}

const update = (userId: string, guildId: string | null = "g1", status = "online"): Update => ({ user: { id: userId }, guildId, status });

test("unpatched captured factory reproduces live presence with stale offline row", () => {
    const h = loadStore(false);
    h.seed("g1", "a", ["u1"]);
    const view = h.render("g1", "a");
    h.dispatch({ type: "PRESENCE_UPDATES", updates: [update("u1")] });
    assert.equal(h.store.getRows("g1", "a")[0].status, "offline");
    assert.deepEqual(view.offline, [true]);
    assert.equal(view.renders, 1);
});

test("presence dispatch updates cached row and version before the subscribed render", () => {
    const h = loadStore(process.env.MEMBER_PRESENCE_BASELINE !== "1");
    h.seed("g1", "a", ["u1", "u2"]);
    const before = h.store.getProps("g1", "a");
    const view = h.render("g1", "a");
    h.reset();
    h.dispatch({ type: "PRESENCE_UPDATES", updates: [update("u1")] });
    if (process.env.MEMBER_PRESENCE_BASELINE !== "1") assert.deepEqual(h.order, ["presence", "member"]);
    assert.equal(h.store.getRows("g1", "a")[0].status, "online");
    assert.equal(h.store.getRows("g1", "a"), before.rows);
    assert.equal(h.store.getProps("g1", "a").version, before.version + 1);
    assert.equal(h.store.getRows("g1", "a")[0].activities, h.activities);
    assert.deepEqual(view.offline, [false, true]);
    assert.equal(view.renders, 2);
    assert.deepEqual(h.builds, ["g1:u1"]);
});

test("duplicate updates touch only that user's cached rows in affected guild lists", () => {
    const h = loadStore();
    for (const [guild, list] of [["g1", "a"], ["g1", "b"], ["g2", "a"], ["g3", "a"]]) h.seed(guild, list, ["u1", "u2"]);
    const other = h.render("g3", "a");
    h.reset();
    h.dispatch({ type: "PRESENCE_UPDATES", updates: [update("u1"), update("u1"), update("u1", "g2")] });
    assert.deepEqual(h.builds, ["g1:u1", "g1:u1", "g2:u1"]);
    assert.deepEqual(h.visits, ["g1:a", "g1:b", "g2:a"]);
    assert.equal(other.renders, 1);
    assert.equal(h.store.getRows("g1", "b")[0].status, "online");
});

test("null guild covers cached rows for only the user without duplicate guild rebuilds", () => {
    const h = loadStore();
    h.seed("g1", "a", ["u1", "u2"]);
    h.seed("g2", "a", ["u1"]);
    h.seed("g3", "a", ["u2"]);
    h.reset();
    h.dispatch({ type: "PRESENCE_UPDATES", updates: [update("u1"), update("u1", null), update("u1", "g2"), update("u1", null)] });
    assert.deepEqual(h.builds, ["g1:u1", "g2:u1"]);
    assert.equal(h.store.getRows("g2", "a")[0].status, "online");
    assert.equal(h.store.getRows("g3", "a")[0].status, "offline");
});

test("self rows keep the native self-presence source", () => {
    const h = loadStore();
    h.seed("g1", "a", ["me"]);
    h.reset();
    h.dispatch({ type: "PRESENCE_UPDATES", updates: [update("me", null, "offline")] });
    assert.equal(h.store.getRows("g1", "a")[0].status, "idle");
    assert.deepEqual(h.builds, ["g1:me"]);
});

test("missing users and empty batches cause no rebuild or store notification", () => {
    const h = loadStore();
    h.seed("g1", "a", ["u1"]);
    h.seed("g2", "a", ["u2"]);
    const before = h.store.getProps("g1", "a").version;
    let notifications = 0;
    const original = h.store.getProps.bind(h.store);
    h.render("g1", "a");
    h.store.getProps = (...args) => { notifications++; return original(...args); };
    h.reset();
    h.dispatch({ type: "PRESENCE_UPDATES", updates: [update("missing")] });
    assert.deepEqual(h.visits, ["g1:a"]);
    h.reset();
    h.dispatch({ type: "PRESENCE_UPDATES", updates: [] });
    assert.deepEqual(h.visits, []);
    assert.deepEqual(h.builds, []);
    assert.equal(notifications, 0);
    assert.equal(original("g1", "a").version, before);
    assert.equal(plugin.required, true);
});

test("missing rows stay skipped even on a presence burst", () => {
    const h = loadStore();
    h.seed("g1", "a", ["u1"]);
    h.reset();
    h.dispatch({ type: "PRESENCE_UPDATES", updates: Array.from({ length: 50 }, (_, i) => update(`missing-${i}`)) });
    assert.equal(new Set(h.visits).size, 1);
    assert.deepEqual(h.builds, []);
    assert.equal(h.store.getProps("g1", "a").version, 1);
});

test("presence updates reuse a stale presence entry until the user leaves or changes", () => {
    const h = loadStore();
    h.seed("g1", "a", ["u1"]);
    h.presence.handle({ type: "PRESENCE_UPDATES", updates: [update("u1", "g1", "online")] });
    assert.equal(h.store.getRows("g1", "a")[0].status, "offline", "presence store alone does not refresh the cache");
    h.dispatch({ type: "PRESENCE_UPDATES", updates: [update("u1", "g1", "idle")] });
    assert.equal(h.store.getRows("g1", "a")[0].status, "idle");
});

test("an update for the same user in another guild leaves this cached row alone", () => {
    const h = loadStore();
    h.seed("g1", "a", ["u1"]);
    h.seed("g2", "a", ["u1"]);
    h.reset();
    h.dispatch({ type: "PRESENCE_UPDATES", updates: [update("u1", "g2", "online")] });
    assert.deepEqual(h.visits, ["g2:a"]);
    assert.deepEqual(h.builds, ["g2:u1"]);
    assert.equal(h.store.getRows("g1", "a")[0].status, "offline");
    assert.equal(h.store.getRows("g2", "a")[0].status, "online");
});
