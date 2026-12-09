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

import { setStyleClassNames } from "@api/Styles";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { filters, findCssClasses, waitFor } from "@webpack";

import managedStyle from "./style.css?managed";

export default definePlugin({
    id: "MemberListDecoratorsAPI",
    name: "MemberListDecoratorsAPI",
    description: "API to add decorators to member list (both in servers and DMs)",
    authors: [Devs.TheSun, Devs.Ven],

    managedStyle,

    start() {
        const apply = () => {
            const cls = findCssClasses("withDisplayNameStyles", "name");
            if (cls?.withDisplayNameStyles && cls?.name) {
                setStyleClassNames(managedStyle, {
                    withDisplayNameStyles: cls.withDisplayNameStyles.split(" ")[0],
                    name: cls.name.split(" ")[0],
                });
                return true;
            }
            return false;
        };
        if (!apply()) {
            waitFor(filters.byClassNames("withDisplayNameStyles", "name"), apply);
        }
    },

    patches: [
        {
            find: "#{intl::GUILD_OWNER}),children:",
            replacement: [
                {
                    match: /children:\[(?=.{0,300},lostPermissionTooltipText:)/,
                    replace: "children:[Vencord.Api.MemberListDecorators.__getDecorators(arguments[0],'guild'),"
                }
            ]
        },
        {
            find: "PrivateChannel.renderAvatar",
            replacement: {
                match: /decorators:(\i\.isSystemDM\(\)\?.{0,100}:null)/,
                replace: "decorators:[Vencord.Api.MemberListDecorators.__getDecorators(arguments[0],'dm'),$1]"
            }
        },
    ]
});
