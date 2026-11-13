/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import {
  findGroupChildrenByChildId,
  NavContextMenuPatchCallback,
} from "@api/ContextMenu";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { findByPropsLazy, findStoreLazy } from "@webpack";
import {
  ChannelStore,
  FluxDispatcher,
  Menu,
  showToast,
  Toasts,
} from "@webpack/common";

// Find ChannelActionCreators to close DMs
const ChannelActionCreators = findByPropsLazy(
  "openPrivateChannel",
  "closePrivateChannel"
);

// Use PrivateChannelSortStore as in pinDms
const PrivateChannelSortStore = findStoreLazy("PrivateChannelSortStore") as {
  getPrivateChannelIds: () => string[];
};

// Function to close a DM with rate limit
async function closeDMWithDelay(
  channelId: string,
  delay: number
): Promise<void> {
  return new Promise(resolve => {
    setTimeout(() => {
      try {
        const channel = ChannelStore.getChannel(channelId);

        // Check that it's a private DM (type 1) and not a group (type 3)
        if (channel && channel.type === 1) {
          // Use ChannelActionCreators.closePrivateChannel if available
          if (ChannelActionCreators?.closePrivateChannel) {
            ChannelActionCreators.closePrivateChannel(channelId);
          } else {
            // Fallback: use FluxDispatcher
            FluxDispatcher.dispatch({
              type: "CHANNEL_DELETE",
              channel: {
                id: channelId,
                type: 1,
              },
            });
          }
        }
      } catch (err) {
        console.error(`Error closing DM ${channelId}:`, err);
      }
      resolve();
    }, delay);
  });
}

let isClosingAllDMs = false;

async function closeAllDMs() {
  if (isClosingAllDMs) return;
  isClosingAllDMs = true;
  try {
    // Get all private channels via PrivateChannelSortStore
    const privateChannelIds = PrivateChannelSortStore.getPrivateChannelIds();

    let closedCount = 0;
    const dmsToClose: string[] = [];

    // Filter DMs to close (only private DMs, not groups)
    privateChannelIds.forEach((channelId: string) => {
      const channel = ChannelStore.getChannel(channelId);

      // Check that it's a private DM (type 1) and not a group (type 3)
      if (channel && channel.type === 1) {
        dmsToClose.push(channelId);
      }
    });

    if (dmsToClose.length === 0) {
      showToast("ℹ️ No DMs to close", Toasts.Type.MESSAGE);
      return;
    }

    // Close DMs with a constant 50ms delay per channel
    for (let i = 0; i < dmsToClose.length; i++) {
      await closeDMWithDelay(dmsToClose[i], 50);
      closedCount++;
    }

    // Success notification
    showToast(
      `✅ ${closedCount} DM(s) closed with 50ms rate limit`,
      Toasts.Type.SUCCESS
    );
  } catch (error) {
    console.error("Error closing DMs:", error);
    showToast("❌ Error closing DMs", Toasts.Type.FAILURE);
  } finally {
    isClosingAllDMs = false;
  }
}

// Context menu for group DMs
const GroupDMContextMenuPatch: NavContextMenuPatchCallback = (
  children,
  props
) => {
  const container = findGroupChildrenByChildId("leave-channel", children);

  if (container) {
    container.push(
      <Menu.MenuItem
        id="vc-close-all-dms"
        label="Close all DMs"
        action={closeAllDMs}
      />
    );
  }
};

// Context menu for users
const UserContextMenuPatch: NavContextMenuPatchCallback = (children, props) => {
  const container = findGroupChildrenByChildId("close-dm", children);

  if (container) {
    container.push(
      <Menu.MenuItem
        id="vc-close-all-dms-user"
        label="Close all DMs"
        action={closeAllDMs}
      />
    );
  }
};

// Context menu for servers
const ServerContextMenuPatch: NavContextMenuPatchCallback = (
  children,
  props
) => {
  const group = findGroupChildrenByChildId("privacy", children);

  if (group) {
    group.push(
      <Menu.MenuItem
        id="vc-close-all-dms-server"
        label="Close all DMs"
        action={closeAllDMs}
      />
    );
  }
};

export default definePlugin({
  id: "CloseAllDms",
  name: "CloseAllDms",
  description:
    "Closes all private DMs with one click with 50ms rate limit (preserves groups)",
    tags: ["Chat", "Utility"],
  authors: [TestcordDevs.x2b],
  dependencies: ["ContextMenuAPI"],

  contextMenus: {
    "gdm-context": GroupDMContextMenuPatch,
    "user-context": UserContextMenuPatch,
    "guild-context": ServerContextMenuPatch,
  },
});
