/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { FormSwitch } from "@components/FormSwitch";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { FluxDispatcher, Forms, React, Slider } from "@webpack/common";

const configModule = findByPropsLazy("getOutputVolume");

const settings = definePluginSettings({
  // Volume limiting settings
  maxVolume: {
    type: OptionType.SLIDER,
    default: 80,
    description: "Maximum allowed volume (%)",
    markers: [50, 60, 70, 80, 90, 100],
    stickToMarkers: false,
  },
  enableVolumeLimiting: {
    type: OptionType.BOOLEAN,
    default: true,
    description: "Enable system volume limiting",
  },

  // Decibel limiting settings
  maxDecibels: {
    type: OptionType.SLIDER,
    default: -3,
    description: "Maximum allowed decibels (dB)",
    markers: [-20, -15, -10, -6, -3, 0],
    stickToMarkers: false,
  },
  enableDbLimiting: {
    type: OptionType.BOOLEAN,
    default: true,
    description: "Enable audio peak limiting (dB)",
  },

  // Display settings
  showNotifications: {
    type: OptionType.BOOLEAN,
    default: true,
    description: "Show limiting notifications",
  },
  showVisualIndicator: {
    type: OptionType.BOOLEAN,
    default: true,
    description: "Show visual indicator",
  },
});

// Global limiter state
const limiterState = {
  isActive: false,
  limitingCount: 0,
  lastNotification: 0,
};

let isAdjustingVolume = false;

// Function to get current volume
function getCurrentVolume(): number {
  try {
    return configModule.getOutputVolume();
  } catch (error) {
    console.error(
      "Audio Limiter: Error getting volume:",
      error
    );
    return 0;
  }
}

// Function to set volume
function setVolume(volume: number) {
  try {
    FluxDispatcher.dispatch({
      type: "AUDIO_SET_OUTPUT_VOLUME",
      volume: Math.max(0, Math.min(200, volume)),
    });
  } catch (error) {
    console.error(
      "Audio Limiter: Error setting volume:",
      error
    );
  }
}

function enforceVolumeLimit(incomingVolume?: number) {
  if (!limiterState.isActive || !settings.store.enableVolumeLimiting || isAdjustingVolume) return;

  const { maxVolume } = settings.store;
  const currentVolume = typeof incomingVolume === "number" ? incomingVolume : getCurrentVolume();

  if (currentVolume > maxVolume) {
    isAdjustingVolume = true;
    try {
      setVolume(maxVolume);
      limiterState.limitingCount++;

      const now = Date.now();
      if (
        settings.store.showNotifications &&
        now - limiterState.lastNotification > 5000
      ) {
        limiterState.lastNotification = now;
        showNotification({
          title: "Audio Limiter",
          body: `Volume limited from ${Math.round(currentVolume)}% to ${Math.round(maxVolume)}%`,
        });
      }
    } finally {
      isAdjustingVolume = false;
    }
  }
}

function handleAudioSetOutputVolume(action: { volume?: number; }) {
  if (!limiterState.isActive || !settings.store.enableVolumeLimiting || isAdjustingVolume) return;
  const targetVol = typeof action?.volume === "number" ? action.volume : undefined;
  if (targetVol !== undefined && targetVol <= settings.store.maxVolume) return;

  queueMicrotask(() => {
    enforceVolumeLimit();
  });
}

function startLimiter() {
  if (limiterState.isActive) return;

  limiterState.isActive = true;
  FluxDispatcher.subscribe("AUDIO_SET_OUTPUT_VOLUME", handleAudioSetOutputVolume);
  queueMicrotask(() => {
    enforceVolumeLimit();
  });
}

function stopLimiter() {
  if (!limiterState.isActive) return;

  limiterState.isActive = false;
  isAdjustingVolume = false;
  FluxDispatcher.unsubscribe("AUDIO_SET_OUTPUT_VOLUME", handleAudioSetOutputVolume);
  limiterState.limitingCount = 0;
}

// Settings component
const _Slider = Slider as any;

function SettingsPanel() {
  const {
    maxVolume,
    enableVolumeLimiting,
    showNotifications,
  } = settings.use(["maxVolume", "enableVolumeLimiting", "showNotifications"]);

  return (
    <Forms.FormSection>
      <Forms.FormTitle>Limiting Settings</Forms.FormTitle>

      <Forms.FormDivider />

      <Forms.FormText>
        This plugin automatically limits output volume to avoid sounds that are
        too loud.
      </Forms.FormText>

      <Forms.FormDivider />

      <Forms.FormTitle>Maximum Volume (%)</Forms.FormTitle>
      <_Slider
        initialValue={maxVolume}
        onValueChange={(value: number) => {
          settings.store.maxVolume = value;
          queueMicrotask(() => enforceVolumeLimit());
        }}
        min={10}
        max={100}
        markers={[50, 60, 70, 80, 90, 100]}
        stickToMarkers={false}
      />
      <Forms.FormText>
        Maximum allowed volume: {Math.round(maxVolume ?? 80)}%
      </Forms.FormText>

      <Forms.FormDivider />

      <FormSwitch
        title="Enable volume limiting"
        value={Boolean(enableVolumeLimiting)}
        onChange={value => {
          settings.store.enableVolumeLimiting = value;
          if (value) queueMicrotask(() => enforceVolumeLimit());
        }}
      />
      <FormSwitch
        title="Show notifications"
        value={Boolean(showNotifications)}
        onChange={value => (settings.store.showNotifications = value)}
      />

      <Forms.FormDivider />

      <Forms.FormText>
        <strong>Status:</strong> {limiterState.isActive ? "Active" : "Inactive"}
      </Forms.FormText>
      <Forms.FormText>
        <strong>Limitations applied:</strong> {limiterState.limitingCount}
      </Forms.FormText>
    </Forms.FormSection>
  );
}

export default definePlugin({
  id: "AudioLimiter",
  name: "AudioLimiter",
  description:
    "Automatically limits output volume to avoid sounds that are too loud",
  tags: ["Voice", "Utility"],
  authors: [TestcordDevs.x2b],
  settings,
  settingsAboutComponent: SettingsPanel,

  start() {
    startLimiter();
  },

  stop() {
    stopLimiter();
  },
});
