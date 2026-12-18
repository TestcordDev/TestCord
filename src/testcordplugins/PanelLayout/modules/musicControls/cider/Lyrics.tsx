/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button, useEffect, useRef, useState } from "@webpack/common";

import { settings } from "../settings";
import { errorMessage, request, type Session, type Track } from "./api";
import { KaraokeLine } from "./KaraokeLine";
import { loadLyricsSheet, lyricIndexAt, type LyricSheet, type LyricsVariation } from "./lyricsCache";

export function Lyrics({ session, track, position, playing, follow, seek, busy }: {
    session: Session;
    track?: Track;
    position: number;
    playing: boolean;
    follow: boolean;
    seek(position: number): void;
    busy: boolean;
}) {
    const { lyricDelay } = settings.use(["lyricDelay"]);
    const delaySeconds = (lyricDelay ?? 0) / 1000;
    const effectivePosition = Math.max(0, position + delaySeconds);

    const [sheet, setSheet] = useState<LyricSheet>();
    const [retry, setRetry] = useState(0);
    const [problem, setProblem] = useState("");
    const [variation, setVariation] = useState("");
    const [language, setLanguage] = useState("");
    const [voices, setVoices] = useState<LyricsVariation[]>();
    const [languages, setLanguages] = useState<{ label: string; value: string; }[]>();
    const [translation, setTranslation] = useState<{ line: string; translation: string; }[]>();
    const [detailsError, setDetailsError] = useState("");
    const [translationError, setTranslationError] = useState("");
    const list = useRef<HTMLDivElement>(null);
    const current = useRef<HTMLDivElement>(null);
    const allowed = session.allows("lyrics");
    const canSeek = session.allows("playback") && !!track;
    const { token } = session;
    const trackId = track?.playParams?.catalogId ?? track?.id ?? track?.playParams?.id;
    const lyricsId = trackId ?? sheet?.id;

    useEffect(() => {
        if (!allowed || (!track && session.allows("playback"))) return;
        let active = true;
        setProblem("");
        setSheet(undefined);
        const path = variation && lyricsId
            ? `lyrics/${encodeURIComponent(lyricsId)}/variations/${variation}?words=true`
            : trackId ? `lyrics/${encodeURIComponent(trackId)}?words=true` : "lyrics/current?words=true";
        // lyrics/current is only safe to reuse for the same track, so force those.
        loadLyricsSheet(path, token, retry > 0 || !trackId).then(
            data => { if (active) setSheet(data); },
            error => { if (active) setProblem(errorMessage(error)); }
        );
        return () => { active = false; };
    }, [allowed, token, trackId, !!track, variation, retry, track?.name, track?.artistName]);

    useEffect(() => {
        if (!allowed || !lyricsId) return;
        let active = true;
        Promise.allSettled([
            request<{ variations: LyricsVariation[]; }>(`lyrics/${encodeURIComponent(lyricsId)}/variations`, token),
            request<{ languages: { label: string; value: string; }[]; }>("lyrics/languages", token)
        ]).then(([variants, supported]) => {
            if (!active) return;
            if (variants.status === "fulfilled") setVoices(variants.value.data.variations);
            if (supported.status === "fulfilled") setLanguages(supported.value.data.languages);
            else setDetailsError(errorMessage(supported.reason));
        });
        return () => { active = false; };
    }, [allowed, lyricsId, token]);

    useEffect(() => {
        setTranslation(undefined);
        setTranslationError("");
        if (!lyricsId || !language || variation) return;
        let active = true;
        request<{ translations: { line: string; translation: string; }[]; }>(
            `lyrics/${encodeURIComponent(lyricsId)}/translations?${new URLSearchParams({ language })}`, token
        ).then(
            ({ data }) => { if (active) setTranslation(data.translations); },
            error => { if (active) setTranslationError(errorMessage(error)); }
        );
        return () => { active = false; };
    }, [lyricsId, language, token, retry, variation]);

    const timed = sheet?.source.timingType !== "None" && canSeek;
    const line = timed ? lyricIndexAt(sheet, effectivePosition) : -1;
    useEffect(() => {
        const row = current.current;
        const container = list.current;
        if (!follow || !row || !container) return;
        const top = row.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
        const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
        container.scrollTo({ top: Math.max(0, top - (container.clientHeight - row.offsetHeight) / 2), behavior });
    }, [line, follow]);

    if (!allowed) return <p>Grant Lyrics access in Cider to view lyrics.</p>;
    if (!track && session.allows("playback")) return <p>Start a track in Cider to see its lyrics.</p>;
    return <section className="vc-cider-section" aria-label="Cider lyrics">
        <div className="vc-cider-row">
            {!!voices?.length && <label>Version <select value={variation} onChange={e => setVariation(e.currentTarget.value)}>
                <option value="">Cider default</option>
                {voices.map(item => <option key={item.variationId} value={item.variationId}>{item.contributorName ?? `Version ${item.variationId}`}{item.language ? ` (${item.language})` : ""}</option>)}
            </select></label>}
            {!!languages?.length && !variation && <label>Translation <select value={language} onChange={e => setLanguage(e.currentTarget.value)}>
                <option value="">Original</option>
                {languages.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select></label>}
            <Button variant="secondary" onClick={() => setRetry(value => value + 1)}>Reload lyrics</Button>
        </div>
        {detailsError && <p className="vc-cider-error">Translation languages: {detailsError}</p>}
        {translationError && <p role="status" className="vc-cider-error">{translationError}</p>}
        {!sheet && <p role="status">{problem || "Loading lyrics from Cider…"}</p>}
        {sheet && <>
            <p>{sheet.source.contributorName ?? sheet.source.provider}{sheet.writers?.length ? ` · ${sheet.writers.join(", ")}` : ""}</p>
            <div className="vc-cider-list vc-cider-lyric-list" ref={list}>
                {sheet.lines.map((item, i) => {
                    if (item.empty) return null;
                    const active = line === i;
                    const translated = !variation && translation?.find(value => value.line === item.text)?.translation;
                    return <div className="vc-cider-lyric" key={i} ref={active ? current : undefined} aria-current={active || undefined}>
                        <KaraokeLine line={item} active={active} position={effectivePosition} playing={playing} delaySeconds={delaySeconds} />
                        {translated && <p>{translated}</p>}
                        {active && timed && <Button disabled={busy} variant="secondary" onClick={() => seek(item.start)}>Replay line</Button>}
                    </div>;
                })}
            </div>
        </>}
    </section>;
}
