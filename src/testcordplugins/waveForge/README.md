# WaveForge

A fork of Vencord's VoiceMessages with a studio-style editor: trim, voice effects, a waveform designer and custom lengths.

Right click the upload button and pick **WaveForge Voice Message**. Turn off the original VoiceMessages plugin first, otherwise you get two menu entries.

## What it does

**Audio**
- Record (browser engine by default) or upload any audio file. Anything that isn't OggOpus is converted automatically, so it plays on iOS too
- Trim with draggable handles, or trim silence in one click
- Voice effects: speed/pitch, volume, echo, fades, normalize, noise gate, reverse, robot, telephone, lo-fi, plus presets such as Chipmunk, Deep voice and Cave

**Waveform**
- From the real audio, or generated: speech-like, heartbeat, sine, sawtooth, pulse, stairs, noise, and Morse code (Latin and Cyrillic)
- Paint it by hand. Undo, invert, reverse, mirror, smooth, steps, normalize, jitter, fades and shifting
- Save waveforms to a library, or copy the waveform from another audio file

**Length**
- Show any length from 0.1 seconds to 23:59:59 in chat
- The length can also be written into the audio file itself, which is what players read it from
- After sending you are told whether Discord kept the length

## Fixes over VoiceMessages

- Discord's own "Record Voice Message" entry is hidden by default. Its recorder can crash Discord (setting: Hide Discord's built-in button)
- Recording uses the browser engine. If the native recorder ever takes Discord down, the plugin notices on the next start and switches itself over
- The waveform of real audio was computed from the wrong samples. Fixed
- Audio too long to decode safely is not decoded, instead of running Discord out of memory
- Errors from Discord when sending are shown instead of being swallowed
- The preview can't take the whole window down if Discord's player fails

## Install

Copy the folder to `src/userplugins/waveForge/` and rebuild.
