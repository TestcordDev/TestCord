/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button, TextInput, useEffect, useState } from "@webpack/common";

import { type Envelope, errorMessage, request, type Resource, type Session, type Track } from "./api";

export interface SectionProps {
    session: Session;
    busy: boolean;
    version: number;
    mutate(path: string, method?: "POST" | "PATCH" | "PUT" | "DELETE", body?: Record<string, unknown>): void;
}

function useData<T>(path: string | undefined, token: string, version: number) {
    const [result, setResult] = useState<{ key: string; response?: Envelope<T>; error?: string; }>();
    const key = JSON.stringify([path, token, version]);
    useEffect(() => {
        if (!path) return;
        let active = true;
        request<T>(path, token).then(
            response => { if (active) setResult({ key, response }); },
            error => { if (active) setResult({ key, error: errorMessage(error) }); }
        );
        return () => { active = false; };
    }, [key]);
    return result?.key === key ? result : undefined;
}

const pageSize = 20;
function Page({ offset, next, setOffset, busy }: { offset: number; next: boolean; setOffset(offset: number): void; busy: boolean; }) {
    return <div className="vc-cider-row">
        <Button variant="secondary" disabled={busy || offset === 0} onClick={() => setOffset(Math.max(0, offset - pageSize))}>Previous page</Button>
        <span>Page {offset / pageSize + 1}</span>
        <Button variant="secondary" disabled={busy || !next} onClick={() => setOffset(offset + pageSize)}>Next page</Button>
    </div>;
}

export function Queue({ session, busy, version, mutate }: SectionProps) {
    const [offset, setOffset] = useState(0);
    const [refresh, setRefresh] = useState(0);
    const [confirmClear, setConfirmClear] = useState(false);
    const allowed = session.allows("queue");
    const result = useData<{ items: { track: Resource; source: string; }[]; position: number; }>(
        allowed ? `queue?offset=${offset}&limit=${pageSize}` : undefined, session.token, version + refresh
    );
    const optimizer = useData<{ enabled: boolean; busy: boolean; }>(
        allowed ? "queue/smart-optimizer" : undefined, session.token, version + refresh
    );
    const queue = result?.response?.data;
    const total = result?.response?.meta?.total;
    const next = total == null ? queue?.items.length === pageSize : offset + pageSize < total;
    const move = (from: number, to: number) => mutate("queue/move", "POST", { from, to });

    if (!allowed) return <p>Grant Queue access in Cider to manage upcoming tracks.</p>;
    return <section className="vc-cider-section" aria-label="Cider queue">
        <div className="vc-cider-row">
            <Button variant="secondary" disabled={busy} onClick={() => setRefresh(value => value + 1)}>Refresh queue</Button>
            <Button variant="secondary" disabled={busy || !queue?.items.length} onClick={() => mutate("queue/shuffle")}>Shuffle queue</Button>
            {optimizer?.response && <Button variant="secondary" disabled={busy || optimizer.response.data.busy} onClick={() => mutate("queue/smart-optimizer/toggle")}>
                Smart optimizer {optimizer.response.data.enabled ? "on" : "off"}
            </Button>}
            {confirmClear ? <>
                <Button variant="critical-primary" disabled={busy} onClick={() => {
                    setConfirmClear(false);
                    setOffset(0);
                    mutate("queue", "DELETE");
                }}>Confirm clear queue</Button>
                <Button variant="secondary" onClick={() => setConfirmClear(false)}>Cancel</Button>
            </> : <Button variant="secondary" disabled={busy || !queue?.items.length} onClick={() => setConfirmClear(true)}>Clear queue</Button>}
        </div>
        {!queue && <p role="status">{result?.error ?? "Loading queue…"}</p>}
        {queue && <>
            {!queue.items.length && <p>No tracks on this page.</p>}
            <ol className="vc-cider-list" start={offset + 1}>
                {queue.items.map(({ track }, row) => {
                    const index = offset + row;
                    return <li key={`${track.id}:${index}`} className="vc-cider-item" aria-current={index === queue.position || undefined}>
                        <span>{index + 1}. {track.attributes?.name ?? track.id}{track.attributes?.artistName ? ` · ${track.attributes.artistName}` : ""}{index === queue.position ? " · Current track" : ""}</span>
                        <Button variant="secondary" disabled={busy} onClick={() => mutate("queue/jump", "POST", { index })}>Play</Button>
                        <Button variant="secondary" disabled={busy || index === 0} onClick={() => move(index, index - 1)}>Move up</Button>
                        <Button variant="secondary" disabled={busy || (index + 1 >= (total ?? offset + queue.items.length) && !next)} onClick={() => move(index, index + 1)}>Move down</Button>
                        <Button variant="secondary" disabled={busy} onClick={() => mutate(`queue/items/${index}`, "DELETE")}>Remove</Button>
                    </li>;
                })}
            </ol>
        </>}
        <Page offset={offset} next={next} setOffset={setOffset} busy={busy || !result} />
    </section>;
}

const musicSources = ["Catalog songs", "Catalog albums", "Catalog playlists", "Library songs", "Library albums", "Library artists", "Library playlists", "Recently added"] as const;
const libraryPaths = ["songs", "albums", "artists", "playlists", "recently-added"];
const libraryTypes = ["library-songs", "library-albums", "library-artists", "library-playlists"];
const catalogTypes = ["songs", "albums", "playlists"];
type MusicSource = typeof musicSources[number];
type LibraryItem = Track & { id: string; type?: string; };

export function Music({ session, version, busy, mutate }: SectionProps) {
    const [source, setSource] = useState<MusicSource>("Catalog songs");
    const [term, setTerm] = useState("");
    const [query, setQuery] = useState("");
    const [offset, setOffset] = useState(0);
    const [playlist, setPlaylist] = useState("");
    const [parent, setParent] = useState<{ label: string; path: string; type: string; }>();
    const sourceIndex = musicSources.indexOf(source);
    const catalog = sourceIndex < catalogTypes.length;
    const type = catalogTypes[sourceIndex];
    const allowed = session.allows("library");
    const paging = `offset=${offset}&limit=${pageSize}`;
    const path = catalog
        ? query && `amapi/search?${new URLSearchParams({ term: query, types: type })}&${paging}`
        : `library/${parent?.path ?? libraryPaths[sourceIndex - catalogTypes.length]}?${paging}`;
    const result = useData<{ items: LibraryItem[]; } | { results: Record<string, { data: Resource[]; next?: string; }>; }>(
        allowed && path ? path : undefined, session.token, version
    );
    const status = useData<{ inLibrary: boolean; rating: number; }>(
        allowed && !catalog ? "library/now-playing/status" : undefined, session.token, version
    )?.response?.data;
    const data = result?.response?.data;
    const list = data && ("items" in data
        ? data.items.map(item => ({ id: item.id, type: item.type ?? parent?.type ?? libraryTypes[sourceIndex - catalogTypes.length], attributes: item }))
        : data.results[type]?.data ?? []);
    const next = data && ("items" in data
        ? offset + pageSize < (result?.response?.meta?.total ?? offset + data.items.length + Number(data.items.length === pageSize))
        : !!data.results[type]?.next);

    if (!allowed) return <p>Grant Library access in Cider to search Apple Music and browse your library.</p>;
    return <section className="vc-cider-section" aria-label="Apple Music and library">
        <div className="vc-cider-row">
            <label>Browse <select value={source} onChange={e => {
                const value = musicSources.find(item => item === e.currentTarget.value);
                if (!value) return;
                setSource(value);
                setOffset(0);
                setParent(undefined);
            }}>
                {musicSources.map(item => <option key={item}>{item}</option>)}
            </select></label>
            {parent && <Button variant="secondary" onClick={() => { setParent(undefined); setOffset(0); }}>Back to {source.toLowerCase()}</Button>}
        </div>
        {catalog && <form className="vc-cider-row" onSubmit={e => { e.preventDefault(); setOffset(0); setQuery(term.trim()); }}>
            <TextInput aria-label="Search Apple Music" placeholder="Search Apple Music" value={term} onChange={setTerm} />
            <Button type="submit" disabled={!term.trim()}>Search</Button>
        </form>}
        {!catalog && <div className="vc-cider-row">
            <Button variant="secondary" disabled={busy || !status || status.inLibrary} onClick={() => mutate("library/now-playing/add")}>{status?.inLibrary ? "Current track is in library" : "Add current track"}</Button>
            <Button variant="secondary" disabled={busy || !status} onClick={() => {
                if (status?.rating === 1) mutate("library/now-playing/rating", "DELETE");
                else mutate("library/now-playing/love");
            }}>{status?.rating === 1 ? "Clear current track favorite" : "Favorite current track"}</Button>
        </div>}
        {source === "Library playlists" && !parent && <form className="vc-cider-row" onSubmit={e => {
            e.preventDefault();
            if (playlist.trim()) mutate("playlists", "POST", { name: playlist.trim() });
        }}>
            <TextInput aria-label="New playlist name" placeholder="New playlist name" maxLength={200} value={playlist} onChange={setPlaylist} />
            <Button type="submit" disabled={busy || !playlist.trim()}>Create playlist</Button>
        </form>}
        {parent && <h3>{parent.label}</h3>}
        {path && !list && <p role="status">{result?.error ?? "Loading music…"}</p>}
        {list && <>
            {!list.length && <p>No results.</p>}
            <ul className="vc-cider-list">
                {list.map(item => {
                    const label = item.attributes?.name ?? item.id;
                    const resource = { id: item.id, type: item.type };
                    const detail = item.type === "library-artists" ? "albums" : ["library-playlists", "library-albums"].includes(item.type) ? "songs" : undefined;
                    const folder = item.type.replace(/^library-/, "");
                    const canPlay = session.allows("playback") && /^(?:library-)?(?:songs|music-videos|albums|playlists)$/.test(item.type);
                    return <li key={`${item.type}:${item.id}`} className="vc-cider-item">
                        <span>{label}{item.attributes?.artistName ? ` · ${item.attributes.artistName}` : ""}</span>
                        {detail && !parent && <Button variant="secondary" onClick={() => {
                            setOffset(0);
                            setParent({ label, path: `${folder}/${encodeURIComponent(item.id)}/${detail}`, type: `library-${detail}` });
                        }}>Browse</Button>}
                        {canPlay && <Button variant="secondary" disabled={busy} onClick={() => mutate(
                            catalog && item.type !== "songs" ? "playback/play-collection" : "playback/play-item", "POST", resource
                        )}>Play</Button>}
                        {item.type === "songs" && session.allows("queue") && <>
                            <Button variant="secondary" disabled={busy} onClick={() => mutate("queue/add-next", "POST", resource)}>Play next</Button>
                            <Button variant="secondary" disabled={busy} onClick={() => mutate("queue/add-later", "POST", resource)}>Add to queue</Button>
                        </>}
                    </li>;
                })}
            </ul>
            <Page offset={offset} next={!!next} setOffset={setOffset} busy={busy} />
        </>}
    </section>;
}

const toggles = [
    ["Crossfade", "crossfade"],
    ["Automix", "automix"],
    ["Dolby Atmos", "atmos"]
] as const;

export function Audio(props: SectionProps) {
    const { session, busy, version, mutate } = props;
    const allowed = session.allows("audio");
    const playbackAllowed = session.allows("playback");
    const volume = useData<{ volume: number; }>(allowed ? "audio/volume" : undefined, session.token, version);
    const listening = useData<{ mode: string; }>(allowed ? "audio/listening-mode" : undefined, session.token, version);
    const capture = useData<{ mode: string; }>(allowed ? "audio/capture" : undefined, session.token, version);
    const quality = useData<{ flavorLabel: string; }>(playbackAllowed ? "playback/audio-quality" : undefined, session.token, version);
    const [vol, setVol] = useState<number>();

    if (!allowed) return <p>Grant Audio access in Cider to adjust sound settings.</p>;
    return <section className="vc-cider-section" aria-label="Cider audio settings">
        {quality?.response && <p>Audio quality {quality.response.data.flavorLabel}</p>}
        <form className="vc-cider-row" onSubmit={e => {
            e.preventDefault();
            if (vol != null) mutate("audio/volume", "PATCH", { volume: vol / 100 });
        }}>
            <label className="vc-cider-slider">Volume {vol ?? Math.round((volume?.response?.data.volume ?? 0) * 100)}%
                <input type="range" min={0} max={100} disabled={busy || !volume?.response}
                    value={vol ?? Math.round((volume?.response?.data.volume ?? 0) * 100)} onChange={e => setVol(Number(e.currentTarget.value))} />
            </label>
            <Button type="submit" disabled={busy || vol == null || !volume?.response}>Set volume</Button>
        </form>
        {volume?.error && <p role="status">{volume.error}</p>}
        <div className="vc-cider-row">
            {toggles.map(([label, path]) => <AudioToggle key={path} {...props} label={label} path={path} />)}
        </div>
        {listening?.response && <label>Listening mode <select value={listening.response.data.mode} disabled={busy} onChange={e => mutate("audio/listening-mode", "PATCH", { mode: e.currentTarget.value })}>
            <option value="off">Off</option>
            <option value="game">Game</option>
            <option value="antifatigue">Anti-fatigue</option>
        </select></label>}
        {capture?.response && <label>Audio output mode <select value={capture.response.data.mode} disabled={busy} onChange={e => mutate("audio/capture", "PATCH", { mode: e.currentTarget.value })}>
            <option value="off">Normal</option>
            <option value="capture">Shared capture</option>
            <option value="exclusive">Exclusive output</option>
        </select></label>}
        {(listening?.error || capture?.error) && <p role="status">{[listening?.error, capture?.error].filter(Boolean).join(" ")}</p>}
    </section>;
}

function AudioToggle({ label, path, session, busy, version, mutate }: SectionProps & { label: string; path: string; }) {
    const result = useData<{ enabled: boolean; }>(`audio/${path}`, session.token, version);
    const enabled = result?.response?.data.enabled;
    return <Button variant="secondary" disabled={busy || enabled == null} onClick={() => mutate(`audio/${path}`, "PATCH", { enabled: !enabled })}>
        {label} {enabled == null ? result?.error ? "unavailable" : "loading" : enabled ? "on" : "off"}
    </Button>;
}
