import { FluxStore } from "..";
import { ApplicationStreamFPS, ApplicationStreamPresets, ApplicationStreamResolutions } from "../../enums";

export interface ApplicationStreamingSettings {
    /** 1 video, 2 documents, 3 custom, 4 auto. */
    preset: ApplicationStreamPresets | number;
    /** stream height in pixels. 0 is the source resolution. */
    resolution: ApplicationStreamResolutions | number;
    /** frame rate in fps. */
    fps: ApplicationStreamFPS | number;
    /** whether the stream includes audio. */
    soundshareEnabled: boolean;
}

export type ApplicationStreamingSettingsState = ApplicationStreamingSettings;

export interface ApplicationStreamingSettingsStore extends FluxStore {
    getState(): ApplicationStreamingSettings;
}
