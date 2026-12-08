/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    id: "HoverPerformance",
    name: "HoverPerformance",
    description: "Eliminates unnecessary React re-renders and layout work during hover interactions across messages, DMs, member list, and tooltips.",
    authors: [Devs.Ven],
    required: true,

    patches: [
        // Message outer (n$):
        // 1. Gate animated-emoji context (tr.x) to messages whose content can contain animated emoji
        // 2. Gate MessageAccessories isInteracting to messages with stickers (only consumer of isInteracting)
        // 3. Stop passing dead isFocused={O||G} prop into React.memo MessagePopover so popover never re-renders on hover
        {
            find: "Message must not be a thread starter message",
            replacement: [
                {
                    match: /((\i)=\i\|\|\i\|\|\i&&\i,(\i)=\2\|\|\i,)(?=\i=\(0,\i\.bG\)\(\[\i\.A\],\(\)=>(\i)\.hasFlag\(\i\.pr7\.HAS_THREAD\))/,
                    replace: '$1_vcEmo=!!($4.content&&($4.content.includes("<a:")||$4.content.includes(".gif")||$4.content.includes("animated=true")))?$3:$2,_vcStk=($4.stickerItems?.length>0||$4.stickers?.length>0)?$3:$2,',
                },
                {
                    match: /((\i)=\(0,\i\.jsx\)\(\i\.x,\{value:)\i(,children:\2\}\);)/,
                    replace: "$1_vcEmo$3",
                },
                {
                    match: /(childrenAccessories:\(0,\i\.\i\)\(\{channelMessageProps:\i,hasSpoilerEmbeds:\i,hasBailedAst:\i,handleContextMenu:\i,isInteracting:)\i(,isAutomodBlockedMessage:)/,
                    replace: "$1_vcStk$2",
                },
                {
                    match: /(setPopout:\i,messagePopouts:\i,isFocused:)\i\|\|\i(,messageWindow:)/,
                    replace: "$1!1$2",
                },
            ],
        },

        // useMessageHover:
        // Deduplicate ANIMATE_CHAT_AVATAR dispatches with a ref on mousemove and skip isHovered state
        // toggles on plain messages (no stickers / no animated emoji) after first hover mounts the popover
        {
            find: "MESSAGE_POPOUT_MENU_OPENED_DESKTOP,{message_id:",
            replacement: {
                match: /function (\i)\((\i)\)\{let\{groupId:(\i),message:(\i),defaultValue:(\i)\}=\2,(\i)=\4\.author\.id,(\i)=`\$\{\3\}:\$\{\6\}`,(\i)=(\i)\.useRef\(\5\),\[(\i),(\i)\]=\9\.useState\(\5\);\8\.current=\10\|\|\8\.current;let (\i)=\9\.useCallback\(\(\)=>\{\(0,\i\.\i\)\(\),\10\|\|\((\i\._\.dispatchKeyed\(\i\.zOV\.ANIMATE_CHAT_AVATAR,\7),!0\),\11\(!0\)\)\},\[\10,\7\]\),(\i)=\9\.useCallback\(\(\)=>\{\13,!1\),\11\(!1\)\},\[\7\]\);return\{hasHovered:\8\.current,isHovered:\10,handleMouseEnter:\12,handleMouseLeave:\14\}\}/,
                replace: 'function $1($2){let{groupId:$3,message:$4,defaultValue:$5}=$2,$6=$4.author.id,$7=`${$3}:${$6}`,$8=$9.useRef($5),[$10,$11]=$9.useState($5),[,_vcTick]=$9.useState(0),_vcHov=$9.useRef(!1),_vcNeed=$9.useRef(!1);_vcNeed.current=$4.stickerItems?.length>0||$4.stickers?.length>0||!!($4.content&&($4.content.includes("<a:")||$4.content.includes(".gif")||$4.content.includes("animated=true")));$8.current=$10||$8.current;let $12=$9.useCallback(()=>{if(!_vcHov.current){_vcHov.current=!0;$13,!0)}if(_vcNeed.current){$10||$11(!0)}else if(!$8.current){$8.current=!0;_vcTick(1)}},[$10,$7]),$14=$9.useCallback(()=>{if(_vcHov.current){_vcHov.current=!1;$13,!1)}$10&&$11(!1)},[$10,$7]);return{hasHovered:$8.current,isHovered:$10,handleMouseEnter:$12,handleMouseLeave:$14}}',
            },
        },

        // BaseMessage: skip animate context setState on hover when message has no gradient role,
        // display name styles, system message, reply, or executed command consuming BaseMessage's animate context
        {
            find: 'location:"BaseMessage"',
            replacement: {
                match: /(childrenExecutedCommand:(\i),childrenHeader:\i,childrenSystemMessage:\i,childrenButtons:\i,childrenMessageContent:\i,childrenAccessories:\i,messageRef:\i,focusProps:\i=\{offset:\{left:4,right:4\}\},hasThread:\i,isSystemMessage:(\i),hasReply:(\i),author:(\i),onMouseEnter:(\i),onMouseLeave:(\i),\.\.\.\i\}=\i,\i=\(0,\i\.bG\)\(\[\i\.A\],\(\)=>\5\?\.guildId==null\|\|\5\?\.colorRoleId==null\?null:\i\.A\.getRole\(\5\.guildId,\5\.colorRoleId\)\),(\i)=\(0,\i\.\i\)\(\5\?\.guildId,\i\)&&\(0,\i\.\i\)\(\5\),\[(\i),(\i)\]=(\i)\.useState\(!1\),)(\i)=\11\.useCallback\((\i)=>\{\10\(!0\),\6\?\.\(\13\)\},\[\6\]\),(\i)=\11\.useCallback\((\i)=>\{\10\(!1\),\7\?\.\(\15\)\},\[\7\]\),(\i=\(0,\i\.\i\)\(\{location:"BaseMessage"\}\)),/,
                replace: "$1_vcNR=$11.useRef(!1),_vcDR=$11.useRef(!1),$12=$11.useCallback($13=>{_vcNR.current&&$10(!0),$6?.($13)},[$6]),$14=$11.useCallback($15=>{_vcDR.current&&$10(!1),$7?.($15)},[$7]),$16,_vcSet=(_vcDR.current=$9,_vcNR.current=$8||$3||$4||null!=$2||$5?.displayNameStyles!=null||$5?.colorStrings?.secondaryColor!=null),",
            },
        },

        // MessageHeader: only subscribe to ANIMATE_CHAT_AVATAR when the author actually has an animated
        // avatar, avatar decoration, or override, avoiding full header re-renders on every message hover
        {
            find: "GuildRoleConnectionEligibilityStore",
            replacement: {
                match: /(\{avatarSrc:(\i),avatarDecorationSrc:(\i),isAnimating:\i,eventHandlers:\i\}=\(0,\i\.A\)\(\{userId:(\i)\.author\.id,guildId:\i,size:\i,animateOnHover:null!=(\i)\?!\i:!\i,avatarDecorationOverride:(\i)\.avatarDecorationOverride,avatarOverride:\6\.avatarOverride\}\),.{0,700}?if\()(\i)\.useEffect\(\(\)=>\{if\(null!=\5\)return (\i\._)\.subscribeKeyed\((\i\.zOV\.ANIMATE_CHAT_AVATAR),`\$\{\5\}:\$\{\4\.author\.id\}`,(\i)\),(\(\)=>\{\8\.unsubscribeKeyed\(\9,`\$\{\5\}:\$\{\4\.author\.id\}`,\10\)\})\},\[\4\.author\.id,\5\]\)/,
                replace: '$1$7.useEffect(()=>{let _vcCan=null!=$3||null!=$6.avatarDecorationOverride||null!=$6.avatarOverride||!!$4.author.avatar?.startsWith("a_")||!!$6.author?.guildMemberAvatar?.startsWith("a_")||("string"==typeof $2&&($2.includes(".gif")||$2.includes("animated=true")));if(null!=$5&&_vcCan)return $8.subscribeKeyed($9,`${$5}:${$4.author.id}`,$10),$11},[$4.author.id,$5,$3,$2,$6.avatarDecorationOverride,$6.avatarOverride,$4.author.avatar,$6.author?.guildMemberAvatar])',
            },
        },
    ],
});
