/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { type MdEnv, renderMarkdown, stripMarkdown } from "../markdown";
import type { ExAttachment, ExEmbed, ExMessage } from "../types";
import { escapeHtml, formatLongDate, formatMediumDateTime, formatShortTime, formatSize, safeUrl } from "../utils";
import { isSystem, type MsgBuildCtx, partSuffix, rangeText, systemText } from "./shared";

const CSS = `
:root{--bg:#313338;--panel:#2b2d31;--panel2:#232428;--tx:#dbdee1;--tx-hi:#f2f3f5;--mut:#949ba4;--link:#00a8fc;--brand:#5865f2;--bd:#3f4147;--hover:rgba(2,2,2,.06);--mention-bg:rgba(88,101,242,.3);--mention-tx:#c9cdfb;--code:#1e1f22;--del:rgba(242,63,67,.1);--hl:rgba(88,101,242,.25);color-scheme:dark}
:root[data-theme=light]{--bg:#fff;--panel:#f2f3f5;--panel2:#e3e5e8;--tx:#313338;--tx-hi:#060607;--mut:#5c5e66;--link:#006ce7;--bd:#e1e2e4;--hover:rgba(6,6,7,.03);--mention-bg:rgba(88,101,242,.15);--mention-tx:#3c45a5;--code:#f2f3f5;--del:rgba(242,63,67,.08);--hl:rgba(88,101,242,.15);color-scheme:light}
@media(prefers-color-scheme:light){:root[data-theme=auto]{--bg:#fff;--panel:#f2f3f5;--panel2:#e3e5e8;--tx:#313338;--tx-hi:#060607;--mut:#5c5e66;--link:#006ce7;--bd:#e1e2e4;--hover:rgba(6,6,7,.03);--mention-bg:rgba(88,101,242,.15);--mention-tx:#3c45a5;--code:#f2f3f5;--del:rgba(242,63,67,.08);--hl:rgba(88,101,242,.15);color-scheme:light}}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--tx);font:16px/1.375 "gg sans","Noto Sans","Segoe UI",system-ui,-apple-system,Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--link);text-decoration:none}a:hover{text-decoration:underline}
.top{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:14px;padding:12px 20px;background:var(--panel);border-bottom:1px solid var(--bd)}
.top img{width:44px;height:44px;border-radius:50%;flex:none;object-fit:cover}
.top .ttl{min-width:0;flex:1}.top .g{font-size:12px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.top .c{font-size:18px;font-weight:700;color:var(--tx-hi);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.top .t{font-size:12px;color:var(--mut);max-width:60ch;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tools{display:flex;align-items:center;gap:8px}
.tools input{width:220px;padding:7px 10px;border-radius:6px;border:1px solid var(--bd);background:var(--panel2);color:var(--tx);font:inherit;font-size:14px;outline:none}
.tools input:focus{border-color:var(--brand)}.tools button{border:0;border-radius:6px;padding:7px 10px;background:var(--panel2);color:var(--tx);cursor:pointer;font:inherit;font-size:14px}
#cnt{font-size:12px;color:var(--mut);min-width:60px}
.meta{padding:10px 20px;font-size:12px;color:var(--mut);border-bottom:1px solid var(--bd)}
main{max-width:1100px;margin:0 auto;padding:8px 0 40px}
.div{display:flex;align-items:center;gap:8px;margin:20px 16px 6px;color:var(--mut);font-size:12px;font-weight:600}.div:before,.div:after{content:"";flex:1;height:1px;background:var(--bd)}
.grp{display:grid;grid-template-columns:40px minmax(0,1fr);column-gap:16px;padding:2px 16px 2px;margin-top:17px}
.grp.noav{grid-template-columns:minmax(0,1fr)}.grp.noav .av{display:none}
.grp .reply{grid-column:2;grid-row:1}.grp.noav .reply{grid-column:1}
.grp .av{grid-column:1;grid-row:2;width:40px;height:40px;border-radius:50%;object-fit:cover;margin-top:2px}
.grp .bd{grid-column:2;grid-row:2;min-width:0}.grp.noav .bd{grid-column:1}
.hd{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;line-height:1.375rem}
.au{font-weight:500;color:var(--tx-hi);font-size:1rem}
.tag{font-size:10px;font-weight:600;padding:0 4px;border-radius:3px;background:var(--brand);color:#fff;text-transform:uppercase;line-height:15px;align-self:center}
.tm{font-size:12px;color:var(--mut)}.pin{font-size:12px}
.msg{position:relative;padding:1px 0;word-break:break-word;overflow-wrap:anywhere}
.msg:hover{background:var(--hover)}
.msg .ht{position:absolute;left:-56px;width:40px;text-align:right;font-size:11px;color:var(--mut);visibility:hidden;line-height:1.375rem}
.msg:hover .ht{visibility:visible}
.msg:target{background:var(--hl)}
.msg.deleted{background:var(--del);box-shadow:inset 2px 0 0 #f23f43;padding-left:6px}
.dl{font-size:11px;color:#f23f43;margin-left:6px}
.ed{font-size:10px;color:var(--mut);margin-left:4px}
.reply{display:flex;align-items:center;gap:6px;font-size:14px;color:var(--mut);margin-bottom:2px;min-width:0;position:relative;padding-left:2px}
.reply:before{content:"";position:absolute;left:-36px;top:50%;width:30px;height:12px;border-left:2px solid var(--bd);border-top:2px solid var(--bd);border-top-left-radius:6px}
.noav .reply:before{display:none}
.reply img{width:16px;height:16px;border-radius:50%}.reply .rn{font-weight:500;white-space:nowrap}.reply .rt{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.reply a{color:inherit}.reply.missing{font-style:italic}
.sys{display:flex;gap:10px;align-items:baseline;padding:4px 16px 4px 20px;color:var(--mut);font-size:15px;margin-top:6px}.sys b{color:var(--tx-hi);font-weight:500}.sys .ic{width:20px;text-align:center;flex:none}
.sys:hover{background:var(--hover)}.sys:target{background:var(--hl)}
.mention{background:var(--mention-bg);color:var(--mention-tx);border-radius:3px;padding:0 2px;font-weight:500}
.timestamp{background:var(--panel);border-radius:3px;padding:0 2px}
.emoji{width:22px;height:22px;vertical-align:-5px;object-fit:contain}.emoji--jumbo{width:48px;height:48px;vertical-align:-10px}
code.inline{background:var(--code);padding:.1em .3em;border-radius:4px;font:85% Consolas,"Courier New",monospace}
pre.codeblock{background:var(--code);border:1px solid var(--bd);border-radius:4px;padding:8px;margin:6px 0;overflow:auto;max-width:100%}pre.codeblock code{font:14px/1.2 Consolas,"Courier New",monospace;white-space:pre}
blockquote{margin:2px 0;padding:0 8px 0 12px;border-left:4px solid var(--bd);border-radius:2px}
.h{font-weight:700;margin:8px 0 4px;color:var(--tx-hi)}.h1{font-size:1.5rem}.h2{font-size:1.25rem}.h3{font-size:1rem}
.subtext{font-size:12px;color:var(--mut)}ul,ol{margin:4px 0;padding-left:28px}
.spoiler{background:var(--panel2);color:transparent;border-radius:3px;cursor:pointer;padding:0 2px;user-select:none}.spoiler.on{background:var(--panel);color:inherit;user-select:auto}.spoiler img{visibility:hidden}.spoiler.on img{visibility:visible}
.att{margin:4px 0}.att img,.att video{max-width:min(520px,100%);max-height:350px;border-radius:6px;display:block;cursor:zoom-in;background:var(--panel)}.att video{cursor:default}.att audio{width:min(420px,100%)}
.att.sp img,.att.sp video{filter:blur(40px)}.att.sp:hover img{filter:none}
.att .cap{font-size:12px;color:var(--mut);margin-top:2px}
.file{display:inline-flex;align-items:center;gap:10px;padding:10px 12px;margin:4px 0;background:var(--panel);border:1px solid var(--bd);border-radius:6px;max-width:min(420px,100%)}.file .ic{font-size:22px}.file .nm{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.file .sz{font-size:12px;color:var(--mut)}
.embed{display:grid;max-width:520px;margin:4px 0;padding:8px 14px 12px 12px;background:var(--panel);border:1px solid var(--bd);border-left:4px solid var(--brand);border-radius:4px;gap:4px;font-size:14px}
.embed .eth{float:right;margin-left:16px;max-width:80px;max-height:80px;border-radius:4px}
.embed .ea{display:flex;align-items:center;gap:8px;font-weight:600;color:var(--tx-hi)}.embed .ea img{width:24px;height:24px;border-radius:50%}
.embed .ep{font-size:12px;color:var(--mut)}.embed .et{font-weight:700;color:var(--link);font-size:16px}.embed .et.n{color:var(--tx-hi)}
.embed .ed2{white-space:normal}.embed .ef{display:grid;grid-template-columns:repeat(12,1fr);gap:8px;margin-top:4px}.embed .ef>div{grid-column:1/-1;min-width:0}.embed .ef>div.i{grid-column:span 4}
.embed .efn{font-weight:700;color:var(--tx-hi);font-size:13px}.embed .ei img,.embed .ei video{max-width:100%;max-height:300px;border-radius:4px;margin-top:6px;display:block}
.embed .eft{font-size:12px;color:var(--mut);display:flex;align-items:center;gap:6px;margin-top:4px}.embed .eft img{width:20px;height:20px;border-radius:50%}
.sticker{width:160px;height:160px;object-fit:contain;display:block;margin:4px 0}.stk{display:inline-block;padding:4px 8px;margin:2px 0;border-radius:4px;background:var(--panel);font-size:13px}
.rx{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}.rx span{display:inline-flex;align-items:center;gap:6px;padding:2px 7px;border-radius:8px;background:var(--panel);border:1px solid var(--bd);font-size:14px}.rx img{width:16px;height:16px}.rx b{font-size:12px;font-weight:600;color:var(--mut)}
.poll{max-width:480px;margin:6px 0;padding:12px;border-radius:8px;background:var(--panel);border:1px solid var(--bd)}.poll .q{font-weight:700;color:var(--tx-hi);margin-bottom:8px}.poll .a{display:flex;justify-content:space-between;gap:8px;padding:6px 10px;margin:4px 0;border-radius:6px;background:var(--panel2)}.poll .m{font-size:12px;color:var(--mut)}
.fwd{margin:4px 0;padding:6px 10px;border-left:4px solid var(--bd);background:var(--panel);border-radius:0 4px 4px 0}.fwd .fh{font-size:12px;color:var(--mut);margin-bottom:2px}
.btns{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}.btns a,.btns span{padding:4px 12px;border-radius:4px;background:var(--panel2);color:var(--tx);font-size:14px;font-weight:500}
.ix{font-size:13px;color:var(--mut)}.ix b{color:var(--link)}
footer{max-width:1100px;margin:0 auto;padding:20px;text-align:center;font-size:12px;color:var(--mut);border-top:1px solid var(--bd)}
#lb{position:fixed;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.85);cursor:zoom-out}#lb[hidden]{display:none}#lb img{max-width:94vw;max-height:94vh;border-radius:6px}
.hid{display:none!important}
@media(max-width:640px){.tools input{width:120px}.msg .ht{display:none}}
@media print{.top{position:static}.tools,#lb{display:none}}
`;

const JS = `(()=>{const $=i=>document.getElementById(i),q=$('q'),log=$('log'),lb=$('lb');let t;
function run(){const v=q.value.trim().toLowerCase();let n=0;
log.querySelectorAll('.msg,.sys').forEach(el=>{const hit=!v||(el._t??=el.textContent.toLowerCase()).includes(v);el.classList.toggle('hid',!hit);if(hit&&v)n++});
log.querySelectorAll('.grp').forEach(g=>g.classList.toggle('hid',!!v&&!g.querySelector('.msg:not(.hid)')));
log.querySelectorAll('.div').forEach(d=>d.classList.toggle('hid',!!v));
$('cnt').textContent=v?n+(n===1?' match':' matches'):''}
q.addEventListener('input',()=>{clearTimeout(t);t=setTimeout(run,160)});
document.addEventListener('click',e=>{const s=e.target.closest('.spoiler');if(s){s.classList.toggle('on');return}
const i=e.target.closest('img.zoom');if(i){e.preventDefault();lb.firstElementChild.src=i.currentSrc||i.src;lb.hidden=false;return}
if(e.target.closest('#lb'))lb.hidden=true});
document.addEventListener('keydown',e=>{if(e.key==='Escape')lb.hidden=true;if((e.ctrlKey||e.metaKey)&&e.key==='f'&&document.activeElement!==q){}});
$('th').onclick=()=>{const r=document.documentElement;r.dataset.theme=(r.dataset.theme==='light'?'dark':'light')};
})();`;

function attachmentKind(a: ExAttachment): "image" | "video" | "audio" | "file" {
    const ct = a.contentType.toLowerCase();
    const n = a.filename.toLowerCase();
    if (ct.startsWith("image/") || /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/.test(n)) return "image";
    if (ct.startsWith("video/") || /\.(mp4|webm|mov|m4v|mkv)$/.test(n)) return "video";
    if (ct.startsWith("audio/") || /\.(mp3|ogg|wav|flac|m4a|opus)$/.test(n)) return "audio";
    return "file";
}

function fileIcon(name: string): string {
    const n = name.toLowerCase();
    if (/\.(zip|rar|7z|tar|gz)$/.test(n)) return "🗜️";
    if (/\.(pdf)$/.test(n)) return "📕";
    if (/\.(txt|md|log|json|xml|csv)$/.test(n)) return "📄";
    if (/\.(js|ts|py|java|c|cpp|cs|go|rs|html|css|sh)$/.test(n)) return "🧩";
    return "📎";
}

const safeColor = (c: string | null | undefined) => (c && /^#[0-9a-f]{3,8}$/i.test(c) ? c : "");

export function buildMessagesHtml(ctx: MsgBuildCtx): string {
    const { channel, opts, assets } = ctx;
    const { use24h } = opts;
    const env: MdEnv = { resolver: ctx.resolver, asset: u => assets.resolve(u), use24h };
    const md = (s: string, jumbo?: boolean) => renderMarkdown(s, env, { jumbo });
    const url = (u: string | null | undefined) => safeUrl(assets.resolve(u));

    const attachment = (a: ExAttachment): string => {
        const src = url(a.url);
        if (!src) return "";
        const kind = attachmentKind(a);
        const name = escapeHtml(a.filename);
        const sp = a.spoiler ? " sp" : "";
        const alt = escapeHtml(a.description ?? a.filename);
        if (kind === "image") {
            const dims = a.width && a.height ? ` width="${a.width}" height="${a.height}"` : "";
            return `<div class="att${sp}"><img class="zoom" src="${src}" alt="${alt}" loading="lazy"${dims}></div>`;
        }
        if (kind === "video") return `<div class="att${sp}"><video src="${src}" controls preload="metadata"></video><div class="cap">${name} · ${formatSize(a.size)}</div></div>`;
        if (kind === "audio") return `<div class="att"><audio src="${src}" controls preload="none"></audio><div class="cap">${name} · ${formatSize(a.size)}</div></div>`;
        return `<a class="file" href="${src}" target="_blank" rel="noopener noreferrer"><span class="ic">${fileIcon(a.filename)}</span><span><span class="nm">${name}</span><span class="sz">${formatSize(a.size)}</span></span></a>`;
    };

    const embed = (e: ExEmbed): string => {
        // plain image/gif link previews are just the media
        if ((e.type === "image" || e.type === "gifv") && !e.title && !e.description) {
            const m = e.type === "gifv" && e.video ? e.video.url : (e.image ?? e.thumbnail)?.url ?? e.url;
            const s = url(m);
            if (!s) return "";
            return e.type === "gifv" && e.video
                ? `<div class="att"><video src="${s}" controls loop muted preload="metadata"></video></div>`
                : `<div class="att"><img class="zoom" src="${s}" alt="" loading="lazy"></div>`;
        }
        const border = e.color && /^#[0-9a-f]{6}$/i.test(e.color) ? ` style="border-left-color:${e.color}"` : "";
        let h = `<div class="embed"${border}>`;
        if (e.thumbnail && e.type !== "video") h += `<img class="eth" src="${url(e.thumbnail.url)}" alt="" loading="lazy">`;
        if (e.provider && e.type !== "rich") h += `<div class="ep">${escapeHtml(e.provider)}</div>`;
        if (e.author) {
            const icon = e.author.iconUrl ? `<img src="${url(e.author.iconUrl)}" alt="">` : "";
            const nm = escapeHtml(e.author.name);
            h += `<div class="ea">${icon}${e.author.url ? `<a href="${safeUrl(e.author.url)}" target="_blank" rel="noopener noreferrer">${nm}</a>` : nm}</div>`;
        }
        if (e.title) {
            const t = renderMarkdown(e.title, env, { jumbo: false });
            h += e.url ? `<div class="et"><a href="${safeUrl(e.url)}" target="_blank" rel="noopener noreferrer">${t}</a></div>` : `<div class="et n">${t}</div>`;
        }
        if (e.description) h += `<div class="ed2">${md(e.description, false)}</div>`;
        if (e.fields.length) {
            h += '<div class="ef">';
            for (const f of e.fields) h += `<div class="${f.inline ? "i" : ""}"><div class="efn">${md(f.name, false)}</div><div>${md(f.value, false)}</div></div>`;
            h += "</div>";
        }
        if (e.video && (e.type === "gifv" || e.type === "video") && /\.(mp4|webm|mov)(\?|$)/i.test(e.video.url)) {
            h += `<div class="ei"><video src="${url(e.video.url)}" controls preload="metadata"></video></div>`;
        } else if (e.image || (e.type === "video" && e.thumbnail)) {
            const img = e.image ?? e.thumbnail!;
            h += `<div class="ei"><img class="zoom" src="${url(img.url)}" alt="" loading="lazy"></div>`;
        }
        if (e.footer || e.timestamp) {
            const icon = e.footer?.iconUrl ? `<img src="${url(e.footer.iconUrl)}" alt="">` : "";
            const ts = e.timestamp ? formatMediumDateTime(new Date(e.timestamp), use24h) : "";
            h += `<div class="eft">${icon}<span>${escapeHtml([e.footer?.text, ts].filter(Boolean).join(" • "))}</span></div>`;
        }
        return `${h}</div>`;
    };

    const body = (m: ExMessage): string => {
        let h = "";
        if (m.interaction) h += `<div class="ix">used <b>/${escapeHtml(m.interaction.command)}</b></div>`;
        if (m.content) {
            h += md(m.content);
            if (m.editedTimestamp) h += `<span class="ed" title="${escapeHtml(formatMediumDateTime(new Date(m.editedTimestamp), use24h))}">(edited)</span>`;
        } else if (m.editedTimestamp && !m.attachments.length) {
            h += '<span class="ed">(edited)</span>';
        }
        if (m.forwarded) {
            h += `<div class="fwd"><div class="fh">↪ Forwarded</div>${md(m.forwarded.content)}${m.forwarded.attachments.map(attachment).join("")}${m.forwarded.embeds.map(embed).join("")}</div>`;
        }
        for (const a of m.attachments) h += attachment(a);
        for (const e of m.embeds) h += embed(e);
        for (const s of m.stickers) {
            const u = url(s.url);
            h += u ? `<img class="sticker" src="${u}" alt="${escapeHtml(s.name)}" title="${escapeHtml(s.name)}" loading="lazy">` : `<span class="stk">🖼 ${escapeHtml(s.name)} (sticker)</span>`;
        }
        if (m.poll) {
            h += `<div class="poll"><div class="q">${escapeHtml(m.poll.question)}</div>${m.poll.answers.map(a =>
                `<div class="a"><span>${a.emoji ? `${escapeHtml(a.emoji)} ` : ""}${escapeHtml(a.text)}</span>${a.votes !== null ? `<b>${a.votes}</b>` : ""}</div>`).join("")}<div class="m">${m.poll.multiselect ? "Multiple answers" : "Single answer"}${m.poll.finalized ? " · finished" : ""}</div></div>`;
        }
        if (m.buttons.length) h += `<div class="btns">${m.buttons.map(b => (b.url ? `<a href="${safeUrl(b.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(b.label)}</a>` : `<span>${escapeHtml(b.label)}</span>`)).join("")}</div>`;
        if (m.reactions.length) {
            h += `<div class="rx">${m.reactions.map(r => {
                const em = r.emoji.imageUrl ? `<img src="${url(r.emoji.imageUrl)}" alt=":${escapeHtml(r.emoji.name)}:" title=":${escapeHtml(r.emoji.name)}:">` : `<span>${escapeHtml(r.emoji.name)}</span>`;
                return `<span>${em}<b>${r.count}</b></span>`;
            }).join("")}</div>`;
        }
        return h;
    };

    const out: string[] = [];
    let open = false;
    let prev: ExMessage | null = null;
    let prevMs = 0;
    let prevDay = -1;
    const closeGroup = () => { if (open) { out.push("</div></div>"); open = false; } };

    for (const m of ctx.messages) {
        const d = new Date(m.timestamp);
        const ms = d.getTime();
        const day = d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();

        if (day !== prevDay) {
            closeGroup();
            prev = null;
            out.push(`<div class="div"><span>${escapeHtml(formatLongDate(d))}</span></div>`);
            prevDay = day;
        }

        const deleted = m.deleted ? " deleted" : "";
        const mark = m.deleted ? '<span class="dl">deleted</span>' : "";

        if (isSystem(m)) {
            closeGroup();
            prev = null;
            out.push(`<div class="sys${deleted}" id="m-${m.id}"><span class="ic">${m.type === 7 ? "→" : m.type === 6 ? "📌" : m.type === 3 ? "📞" : m.type >= 8 && m.type <= 11 ? "💎" : "•"}</span><span><b style="${safeColor(m.author.color) ? `color:${safeColor(m.author.color)}` : ""}">${escapeHtml(m.author.name)}</b> ${escapeHtml(systemText(m, ctx.resolver, use24h))} <span class="tm">${escapeHtml(formatMediumDateTime(d, use24h))}</span>${mark}</span></div>`);
            continue;
        }

        const hasReply = !!(m.replyPreview || m.replyMissing);
        const grouped = opts.groupMessages && open && prev !== null && prev.author.id === m.author.id && !hasReply && ms - prevMs < 420_000;

        if (!grouped) {
            closeGroup();
            let reply = "";
            if (m.replyPreview) {
                const r = m.replyPreview;
                const target = m.reference?.messageId ? `#m-${m.reference.messageId}` : "#";
                reply = `<div class="reply"><a href="${escapeHtml(target)}" style="display:flex;gap:6px;align-items:center;min-width:0">${opts.includeAvatars ? `<img src="${url(r.authorAvatarUrl)}" alt="">` : ""}<span class="rn" style="${safeColor(r.authorColor) ? `color:${safeColor(r.authorColor)}` : ""}">${escapeHtml(r.authorName)}</span><span class="rt">${escapeHtml(stripMarkdown(r.content) || (r.hasAttachments ? "Click to see attachment" : ""))}</span></a></div>`;
            } else if (m.replyMissing) {
                reply = '<div class="reply missing">Original message was deleted or could not be loaded.</div>';
            }
            const bot = m.author.bot ? '<span class="tag">Bot</span>' : "";
            const pin = m.isPinned ? '<span class="pin" title="Pinned">📌</span>' : "";
            const avatar = opts.includeAvatars ? `<img class="av" src="${url(m.author.avatarUrl)}" alt="" loading="lazy" width="40" height="40">` : "";
            out.push(`<div class="grp${opts.includeAvatars ? "" : " noav"}">${reply}${avatar}<div class="bd"><div class="hd"><span class="au" style="${safeColor(m.author.color) ? `color:${safeColor(m.author.color)}` : ""}">${escapeHtml(m.author.name)}</span>${bot}<span class="tm">${escapeHtml(formatMediumDateTime(d, use24h))}</span>${pin}${mark}</div>`);
            open = true;
        }

        out.push(`<div class="msg${deleted}" id="m-${m.id}"><time class="ht" datetime="${escapeHtml(m.timestamp)}">${escapeHtml(formatShortTime(d, use24h))}</time>${body(m)}</div>`);
        prev = m;
        prevMs = ms;
    }
    closeGroup();

    const { theme } = opts;
    const icon = channel.guildIconUrl ? `<img src="${url(channel.guildIconUrl)}" alt="">` : "";
    const path = channel.categoryName ? `${channel.categoryName} / ` : "";
    const isPlain = channel.type === 1 || channel.type === 3;
    const title = `${isPlain ? "" : "#"}${channel.name}`;
    const range = rangeText(opts);
    const metaParts = [
        `${ctx.messages.length.toLocaleString()} message${ctx.messages.length === 1 ? "" : "s"}${partSuffix(ctx)}`,
        range, ctx.totalMessages !== ctx.messages.length && ctx.part ? `${ctx.totalMessages.toLocaleString()} in total` : "",
    ].filter(Boolean);

    return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(channel.guildName)} - ${escapeHtml(title)}</title><style>${CSS}</style></head><body>
<div class="top">${icon}<div class="ttl"><div class="g">${escapeHtml(channel.guildName)}${path ? ` · ${escapeHtml(channel.categoryName)}` : ""}</div><div class="c">${escapeHtml(title)}</div>${channel.topic ? `<div class="t" title="${escapeHtml(channel.topic)}">${escapeHtml(channel.topic)}</div>` : ""}</div>
<div class="tools"><span id="cnt"></span><input id="q" type="search" placeholder="Search in this export…" aria-label="Search"><button id="th" title="Toggle theme">◐</button></div></div>
<div class="meta">${escapeHtml(metaParts.join(" · "))}</div>
<main id="log">${out.join("")}</main>
<footer>Exported ${escapeHtml(ctx.exportedAt.toLocaleString())} with ExporterEnhanced</footer>
<div id="lb" hidden><img alt=""></div>
<script>${JS}</script></body></html>`;
}
