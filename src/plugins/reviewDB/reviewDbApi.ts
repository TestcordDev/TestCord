/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { PluginNative } from "@utils/types";

import { Auth, authorize, getToken, updateAuth } from "./auth";
import { Review, ReviewDBCurrentUser, ReviewDBUser, ReviewType } from "./entities";
import { settings } from "./settings";
import { showToast } from "./utils";

const Native = VencordNative?.pluginHelpers?.ReviewDB as PluginNative<typeof import("./native")> | undefined;

const API_URL = "https://manti.vendicated.dev/api/reviewdb";

export const REVIEWS_PER_PAGE = 50;

export interface UserReviewsData {
    message: string;
    reviews: Review[];
    updated: boolean;
    hasNextPage: boolean;
    reviewCount: number;
    hasOptedOut: boolean;
}

export interface ReviewVote {
    reviewID: number;
    isUpvote: boolean;
}

interface ReviewVotesData {
    message?: string;
    votes: ReviewVote[];
}

const WarningFlag = 0b00000010;

const reviewsCache = new Map<string, { at: number; data: UserReviewsData; }>();
const REVIEWS_CACHE_TTL = 45_000;
const REVIEWS_CACHE_LIMIT = 100;

function invalidateReviewsCache() {
    reviewsCache.clear();
}

function pruneReviewsCache(now: number) {
    for (const [key, entry] of reviewsCache) {
        if (now - entry.at >= REVIEWS_CACHE_TTL) reviewsCache.delete(key);
    }
    while (reviewsCache.size > REVIEWS_CACHE_LIMIT) {
        const oldest = reviewsCache.keys().next().value;
        if (oldest === undefined) break;
        reviewsCache.delete(oldest);
    }
}

function parseJson(text: string): unknown {
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function getErrorMessage(data: unknown, status: number): string {
    if (data && typeof data === "object" && "message" in data && typeof data.message === "string" && data.message) {
        return data.message;
    }
    return `ReviewDB: Request failed with status ${status}`;
}

async function rdbRequest<T = unknown>(path: string, options: RequestInit = {}): Promise<T | null> {
    const token = await getToken() ?? "";
    const method = (options.method ?? "GET") as "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
    const body = typeof options.body === "string" ? options.body : undefined;

    if (!IS_WEB && Native?.requestReviewDb) {
        const res = await Native.requestReviewDb(path, method, token, body).catch(err => {
            console.error("[ReviewDB] Native request failed", err);
            showToast({ text: "Network error: Failed to connect to ReviewDB.", variant: "critical" });
            return null;
        });

        if (!res) return null;

        const data = parseJson(res.body);

        if (!res.ok) {
            showToast({ text: getErrorMessage(data, res.status), variant: "critical" });
            return null;
        }

        return (data ?? {}) as T;
    }

    const headers: Record<string, string> = {
        Accept: "application/json",
        Authorization: token,
        ...options.headers as Record<string, string>,
    };

    if (options.body) {
        headers["Content-Type"] = "application/json";
    }

    const res = await fetch(API_URL + path, {
        ...options,
        headers,
    }).catch(() => {
        showToast({ text: "Network error: Failed to connect to ReviewDB.", variant: "critical" });
        return null;
    });

    if (!res) return null;

    const data = parseJson(await res.text().catch(() => ""));

    if (!res.ok) {
        showToast({ text: getErrorMessage(data, res.status), variant: "critical" });
        return null;
    }

    return (data ?? {}) as T;
}

export async function getReviews(id: string, { limit, offset = 0, fetchVotes = false }: { limit?: number; offset?: number; fetchVotes?: boolean; } = {}): Promise<UserReviewsData> {
    let flags = 0;
    if (!settings.store.showWarning) flags |= WarningFlag;

    const params = new URLSearchParams();
    if (flags) params.append("flags", String(flags));
    if (offset) params.append("offset", String(offset));
    if (limit) params.append("limit", String(limit));

    const cacheKey = `${id}:${params.toString()}:${fetchVotes ? 1 : 0}`;
    const now = Date.now();
    const cached = reviewsCache.get(cacheKey);
    if (cached && now - cached.at < REVIEWS_CACHE_TTL) return cached.data;

    const votesPromise = fetchVotes ? getReviewVotes(id).catch(() => []) : Promise.resolve([]);
    const query = params.toString();
    const path = `/users/${id}/reviews${query ? `?${query}` : ""}`;

    let ok = false;
    let status = 0;
    let parsed: UserReviewsData | null = null;

    if (!IS_WEB && Native?.requestReviewDb) {
        const nativeRes = await Native.requestReviewDb(path, "GET", "").catch(() => null);
        if (nativeRes) {
            ok = nativeRes.ok;
            status = nativeRes.status;
            if (ok) {
                const body = parseJson(nativeRes.body);
                if (body && typeof body === "object" && Array.isArray((body as UserReviewsData).reviews)) {
                    parsed = body as UserReviewsData;
                }
            }
        }
    } else {
        const req = await fetch(API_URL + path).catch(() => null);
        if (req) {
            ok = req.ok;
            status = req.status;
            if (ok) {
                const body = await req.json().catch(() => null);
                if (body && typeof body === "object" && Array.isArray((body as UserReviewsData).reviews)) {
                    parsed = body as UserReviewsData;
                }
            }
        }
    }

    const res: UserReviewsData = (ok && parsed)
        ? parsed
        : {
            message: status === 429 ? "You are sending requests too fast. Wait a few seconds and try again." : "An Error occured while fetching reviews. Please try again later.",
            reviews: [],
            updated: false,
            hasNextPage: false,
            reviewCount: 0,
            hasOptedOut: false,
        };

    if (!ok || !parsed) {
        showToast({ text: res.message, variant: "critical" });
        return {
            ...res,
            reviews: [
                {
                    id: 0,
                    comment: res.message,
                    star: 0,
                    timestamp: 0,
                    type: ReviewType.System,
                    sender: {
                        id: 0,
                        username: "ReviewDB",
                        profilePhoto: "https://cdn.discordapp.com/avatars/1134864775000629298/3f87ad315b32ee464d84f1270c8d1b37.png?size=256&format=webp&quality=lossless",
                        discordID: "1134864775000629298",
                        badges: []
                    }
                }
            ]
        };
    }

    if (!fetchVotes || res.reviews.length === 0) {
        pruneReviewsCache(Date.now());
        reviewsCache.set(cacheKey, { at: Date.now(), data: res });
        return res;
    }

    const votes = await votesPromise;
    if (votes.length === 0) return res;

    const voteByReviewId = new Map<number, boolean>();
    for (const vote of votes) {
        voteByReviewId.set(vote.reviewID, vote.isUpvote);
    }

    res.reviews = res.reviews.map(review => ({
        ...review,
        userVote: voteByReviewId.get(review.id) ?? null,
    }));

    pruneReviewsCache(Date.now());
    reviewsCache.set(cacheKey, { at: Date.now(), data: res });
    return res;
}

export async function getReviewVotes(id: string): Promise<ReviewVote[]> {
    const token = await getToken();
    if (!token) return [];

    const res = await rdbRequest<ReviewVotesData>(`/users/${id}/reviews/votes`);
    return res?.votes ?? [];
}

export async function addReview(review: { userid: string; comment: string; }): Promise<UserReviewsData | null> {

    const token = await getToken();
    if (!token) {
        showToast({ text: "Please authorize to add a review.", variant: "critical" });
        authorize();
        return null;
    }

    const data = await rdbRequest<UserReviewsData>(`/users/${review.userid}/reviews`, {
        method: "PUT",
        body: JSON.stringify(review),
    });
if (data?.message) showToast({ text: data.message });
    invalidateReviewsCache();
    return data;
}

export async function deleteReview(id: number): Promise<UserReviewsData | null> {
    const data = await rdbRequest<UserReviewsData>(`/users/${id}/reviews`, {
        method: "DELETE",
        body: JSON.stringify({
            reviewid: id
        })
    });
if (data?.message) showToast({ text: data.message });
    invalidateReviewsCache();
    return data;
}

export async function reportReview(id: number) {
    const data = await rdbRequest<UserReviewsData>("/reports", {
        method: "PUT",
        body: JSON.stringify({
            reviewid: id,
        })
    });
    if (data?.message) showToast({ text: data.message });
}

export async function voteReview(id: number, isUpvote: boolean) {
    const token = await getToken();
    if (!token) {
        showToast({ text: "Please authorize to vote on reviews.", variant: "critical" });
        authorize();
        return false;
    }

    const data = await rdbRequest<{ message?: string; }>(`/reviews/${id}/vote`, {
        method: "POST",
        body: JSON.stringify({ isUpvote })
    });

    if (!data) return false;

    invalidateReviewsCache();
    return true;
}

export async function deleteReviewVote(id: number) {
    const token = await getToken();
    if (!token) {
        showToast({ text: "Please authorize to vote on reviews.", variant: "critical" });
        authorize();
        return false;
    }

    const data = await rdbRequest<{ message?: string; }>(`/reviews/${id}/vote`, {
        method: "DELETE",
    });

    if (!data) return false;

    invalidateReviewsCache();
    return true;
}

async function patchBlock(action: "block" | "unblock", userId: string) {
    const data = await rdbRequest("/blocks", {
        method: "PATCH",
        body: JSON.stringify({
            action: action,
            discordId: userId
        })
    });

    if (!data) return;

    showToast({ text: `Successfully ${action}ed user`, variant: "success" });

    if (Auth?.user?.blockedUsers) {
        const newBlockedUsers = action === "block"
            ? [...Auth.user.blockedUsers, userId]
            : Auth.user.blockedUsers.filter(id => id !== userId);
        updateAuth({ user: { ...Auth.user, blockedUsers: newBlockedUsers } });
    }
}

export const blockUser = (userId: string) => patchBlock("block", userId);
export const unblockUser = (userId: string) => patchBlock("unblock", userId);

export async function fetchBlocks(): Promise<ReviewDBUser[]> {
    const res = await rdbRequest<ReviewDBUser[]>("/blocks");
    return Array.isArray(res) ? res : [];
}

export async function getCurrentUserInfo(): Promise<ReviewDBCurrentUser | null> {
    const user = await rdbRequest<ReviewDBCurrentUser>("/users", {
        method: "POST",
    });
    return user && typeof user.discordID === "string" ? user : null;
}

export async function readNotification(id: number) {
    return await rdbRequest(`/notifications?id=${id}`, {
        method: "PATCH"
    });
}
