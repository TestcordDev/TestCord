/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

let active = false;
let origSRD: typeof RTCPeerConnection.prototype.setRemoteDescription | null = null;
let origSLD: typeof RTCPeerConnection.prototype.setLocalDescription | null = null;
let wrappedSRD: typeof RTCPeerConnection.prototype.setRemoteDescription | null = null;
let wrappedSLD: typeof RTCPeerConnection.prototype.setLocalDescription | null = null;

const mungeSDP = (sdp: string) => {
    if (!sdp) return sdp;
    const opusPts = new Set<string>();
    // find the opus codecs by PT (payload type)
    // and add them to a set to update the params later
    // this is a known issue with discord's implementation
    // on chromium based browsers (see https://support.discord.com/hc/en-us/community/posts/23128064608151-Fix-stereo-audio-for-Chromium-based-browsers-perhaps-WebRTC-SDP-issue)
    for (const line of sdp.split(/\r\n/)) {
        const m = line.match(/^a=rtpmap:(\d+)\s+opus\/48000/i);
        if (m) opusPts.add(m[1]);
    }
    if (!opusPts.size) return sdp;

    // now check each line of the SDP for the opus codecs
    // and update the params to include stereo and sprop-stereo
    return sdp.replace(/^a=fmtp:(\d+)\s+(.+)$/gmi, (full, pt, params) => {
        if (!opusPts.has(pt)) return full;
        if (/(\bstereo=1\b)|(\bsprop-stereo=1\b)/i.test(params)) return full;
        const sep = params.endsWith(";") ? "" : ";";
        return `a=fmtp:${pt} ${params}${sep}stereo=1;sprop-stereo=1`;
    });
};

const patchSDPDesc = <T extends { type?: RTCSdpType; sdp?: string; } | undefined>(desc: T): T => {
    if (!desc || !desc.sdp) return desc;
    return { ...desc, sdp: mungeSDP(desc.sdp) };
};

export default definePlugin({
    id: "StereoScreenshareAudio",
    name: "StereoScreenshareAudio",
    description: "Patches Discord's WebRTC SDP to enable stereo audio while watching streams (should only be necessary with vesktop & co.)",
    tags: ["Voice", "Utility"],
    authors: [TestcordDevs.x2b],

    async start() {
        active = true;

        const currentSRD = RTCPeerConnection.prototype.setRemoteDescription;
        if (!wrappedSRD) {
            origSRD = currentSRD;
            wrappedSRD = function (this: RTCPeerConnection, desc: RTCSessionDescriptionInit, ...rest: unknown[]) {
                return (origSRD as (...args: unknown[]) => Promise<void>).call(this, active ? patchSDPDesc(desc) : desc, ...rest);
            } as typeof RTCPeerConnection.prototype.setRemoteDescription;
            RTCPeerConnection.prototype.setRemoteDescription = wrappedSRD;
        } else if (currentSRD === origSRD) {
            RTCPeerConnection.prototype.setRemoteDescription = wrappedSRD;
        }

        const currentSLD = RTCPeerConnection.prototype.setLocalDescription;
        if (!wrappedSLD) {
            origSLD = currentSLD;
            wrappedSLD = function (this: RTCPeerConnection, desc?: RTCLocalSessionDescriptionInit, ...rest: unknown[]) {
                return (origSLD as (...args: unknown[]) => Promise<void>).call(this, active ? patchSDPDesc(desc) : desc, ...rest);
            } as typeof RTCPeerConnection.prototype.setLocalDescription;
            RTCPeerConnection.prototype.setLocalDescription = wrappedSLD;
        } else if (currentSLD === origSLD) {
            RTCPeerConnection.prototype.setLocalDescription = wrappedSLD;
        }
    },

    async stop() {
        active = false;

        // Only restore original method if the prototype property still equals our wrapper;
        // otherwise another plugin wrapped on top of us, so leave its wrapper intact while
        // `active = false` makes our wrapper a pure pass-through.
        if (wrappedSRD && RTCPeerConnection.prototype.setRemoteDescription === wrappedSRD && origSRD) {
            RTCPeerConnection.prototype.setRemoteDescription = origSRD;
            wrappedSRD = null;
            origSRD = null;
        }

        if (wrappedSLD && RTCPeerConnection.prototype.setLocalDescription === wrappedSLD && origSLD) {
            RTCPeerConnection.prototype.setLocalDescription = origSLD;
            wrappedSLD = null;
            origSLD = null;
        }
    },

});
