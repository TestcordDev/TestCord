/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { classNameFactory } from "@utils/css";
import { findByPropsLazy } from "@webpack";
import { DraftType, SelectedChannelStore, showToast, UploadManager, useState } from "@webpack/common";

import type { ScheduledAttachment, ScheduledMessage } from "../types";
import { addEntry, formatDateTime, formatDuration, getChannelDisplayInfo, updateEntry } from "../utils";
import { DestinationPicker } from "./DestinationPicker";
import { ErrorIcon } from "./Icons";

const cl = classNameFactory("vc-ms-");
const ComponentDispatch = findByPropsLazy("dispatchToLastSubscribed");

type Unit = "ms" | "s" | "m" | "h" | "d";

const UNIT_MS: Record<Unit, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

function splitDuration(ms: number): { value: number; unit: Unit; } {
    if (ms % UNIT_MS.d === 0) return { value: ms / UNIT_MS.d, unit: "d" };
    if (ms % UNIT_MS.h === 0) return { value: ms / UNIT_MS.h, unit: "h" };
    if (ms % UNIT_MS.m === 0) return { value: ms / UNIT_MS.m, unit: "m" };
    if (ms % UNIT_MS.s === 0) return { value: ms / UNIT_MS.s, unit: "s" };
    return { value: ms, unit: "ms" };
}

function toLocalInput(timestamp: number): string {
    const date = new Date(timestamp - new Date().getTimezoneOffset() * 60_000);
    return date.toISOString().slice(0, 16);
}

export function EntryForm({ initial, draft, clearComposer, onSaved, onCancel }: {
    initial?: ScheduledMessage;
    draft?: { channelId: string; content: string; attachments?: ScheduledAttachment[]; };
    clearComposer?: boolean;
    onSaved: () => void;
    onCancel: () => void;
}) {
    const initialDelay = initial ? splitDuration(Math.max(UNIT_MS.s, initial.scheduledTime - Date.now())) : { value: 5, unit: "m" as Unit };
    const initialRepeat = initial?.repeatInterval ? splitDuration(initial.repeatInterval) : { value: 1, unit: "s" as Unit };

    const [channelId, setChannelId] = useState<string | null>(initial?.channelId ?? draft?.channelId ?? SelectedChannelStore.getChannelId() ?? null);
    const [content, setContent] = useState(initial?.content ?? draft?.content ?? "");
    const [mode, setMode] = useState<"delay" | "time">("delay");
    const [delayValue, setDelayValue] = useState(String(initialDelay.value));
    const [delayUnit, setDelayUnit] = useState<Unit>(initialDelay.unit);
    const [dateTime, setDateTime] = useState(toLocalInput(initial?.scheduledTime ?? Date.now() + UNIT_MS.h));
    const [repeatEnabled, setRepeatEnabled] = useState(!!initial?.repeatInterval);
    const [repeatValue, setRepeatValue] = useState(String(initialRepeat?.value ?? 1));
    const [repeatUnit, setRepeatUnit] = useState<Unit>(initialRepeat?.unit ?? "s");
    const [repeatCount, setRepeatCount] = useState(initial?.repeatRemaining != null ? String(initial.repeatRemaining) : "");
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);

    const attachments = initial?.attachments ?? draft?.attachments;
    const delayMs = Math.round(Number(delayValue) * UNIT_MS[delayUnit]);
    const repeatMs = Math.round(Number(repeatValue) * UNIT_MS[repeatUnit]);
    const scheduledTime = mode === "delay" ? Date.now() + delayMs : new Date(dateTime).getTime();

    async function submit() {
        if (!channelId) return setError("Pick a server and channel");
        if (!content.trim() && !attachments?.length) return setError("Write a message");
        if (!Number.isSafeInteger(scheduledTime) || scheduledTime <= Date.now()) return setError("Pick a future time");
        if (repeatEnabled && (!Number.isSafeInteger(repeatMs) || repeatMs < 1)) return setError("Choose a positive repeat interval");
        if (repeatEnabled && repeatCount.trim() !== "" && (!/^\d+$/.test(repeatCount) || Number(repeatCount) < 1)) return setError("Count must be a positive whole number");
        if (content.length > 4000) return setError("Message must be under 4000 characters");

        setSaving(true);
        setError("");
        const patch = {
            channelId,
            content,
            scheduledTime,
            attachments,
            repeatInterval: repeatEnabled ? repeatMs : undefined,
            repeatRemaining: repeatEnabled && repeatCount.trim() !== "" ? Number(repeatCount) : undefined
        };

        try {
            const result = initial ? await updateEntry(initial.id, patch) : await addEntry(patch);
            if (!result.ok) {
                setError(result.error ?? "Could not save");
                return;
            }

            if (clearComposer) {
                ComponentDispatch.dispatchToLastSubscribed("CLEAR_TEXT");
                UploadManager.clearAll(channelId, DraftType.ChannelMessage);
            }

            showToast({ text: initial ? "Scheduled message updated" : "Message scheduled", variant: "success" });
            onSaved();
        } finally {
            setSaving(false);
        }
    }

    const summary = [
        mode === "delay" ? `sends ${delayMs > 0 ? `in ${formatDuration(delayMs)}` : "now"}` : `sends ${formatDateTime(scheduledTime)}`,
        repeatEnabled
            ? `repeats every ${formatDuration(repeatMs)}${repeatCount.trim() ? ` × ${repeatCount}` : " forever"}`
            : "once"
    ].join(", ");

    return (
        <div className={cl("form")}>
            <div className={cl("field")}>
                <span className={cl("label")}>Destination</span>
                <DestinationPicker channelId={channelId} onSelect={setChannelId} />
                <span className={cl("hint")}>
                    {channelId ? `Sending to ${getChannelDisplayInfo(channelId).name}` : "No channel selected"}
                </span>
            </div>

            <div className={cl("field")}>
                <span className={cl("label")}>Message</span>
                <textarea
                    className={cl("textarea")}
                    value={content}
                    onChange={event => setContent(event.currentTarget.value)}
                    placeholder="What should be sent?"
                    rows={4}
                    maxLength={4000}
                />
                <span className={cl("hint")}>{content.length}/4000</span>
                {!!attachments?.length && (
                    <span className={cl("hint")}>{attachments.length} attachment(s) will be sent along with it</span>
                )}
            </div>

            <div className={cl("field")}>
                <span className={cl("label")}>When</span>
                <div className={cl("segment")}>
                    <button type="button" className={cl("segment-btn", { active: mode === "delay" })} onClick={() => setMode("delay")}>
                        After a delay
                    </button>
                    <button type="button" className={cl("segment-btn", { active: mode === "time" })} onClick={() => setMode("time")}>
                        At a specific time
                    </button>
                </div>

                {mode === "delay" ? (
                    <div className={cl("row")}>
                        <input
                            className={cl("input", "input-narrow")}
                            type="number"
                            min={1}
                            value={delayValue}
                            onChange={event => setDelayValue(event.currentTarget.value)}
                        />
                        <select className={cl("select")} value={delayUnit} onChange={event => setDelayUnit(event.currentTarget.value as Unit)}>
                            <option value="s">seconds</option>
                            <option value="m">minutes</option>
                            <option value="h">hours</option>
                            <option value="d">days</option>
                        </select>
                    </div>
                ) : (
                    <input
                        className={cl("input")}
                        type="datetime-local"
                        value={dateTime}
                        min={toLocalInput(Date.now())}
                        onChange={event => setDateTime(event.currentTarget.value)}
                    />
                )}
            </div>

            <div className={cl("field")}>
                <label className={cl("check")}>
                    <input type="checkbox" checked={repeatEnabled} onChange={event => setRepeatEnabled(event.currentTarget.checked)} />
                    <span>Keep sending it over and over</span>
                </label>

                {repeatEnabled && (
                    <div className={cl("row")}>
                        <span className={cl("hint")}>every</span>
                        <input
                            className={cl("input", "input-narrow")}
                            type="number"
                            min={1}
                            value={repeatValue}
                            onChange={event => setRepeatValue(event.currentTarget.value)}
                        />
                        <select className={cl("select")} value={repeatUnit} onChange={event => setRepeatUnit(event.currentTarget.value as Unit)}>
                            <option value="ms">milliseconds</option>
                            <option value="s">seconds</option>
                            <option value="m">minutes</option>
                            <option value="h">hours</option>
                            <option value="d">days</option>
                        </select>
                        <span className={cl("hint")}>times</span>
                        <input
                            className={cl("input", "input-narrow")}
                            type="number"
                            min={1}
                            value={repeatCount}
                            placeholder="∞"
                            onChange={event => setRepeatCount(event.currentTarget.value)}
                        />
                    </div>
                )}
            </div>

            {error && (
                <div className={cl("error")}>
                    <ErrorIcon width={16} height={16} />
                    <span>{error}</span>
                </div>
            )}

            <div className={cl("form-footer")}>
                <span className={cl("hint")}>{summary}</span>
                <div className={cl("row")}>
                    <Button size="small" variant="secondary" onClick={onCancel}>Cancel</Button>
                    <Button size="small" disabled={saving} onClick={submit}>{saving ? "Saving…" : initial ? "Save changes" : "Schedule"}</Button>
                </div>
            </div>
        </div>
    );
}
