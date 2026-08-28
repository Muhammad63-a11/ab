# ClipMuxer Mobile — Expo Android

This is a native Android Expo conversion of the supplied ClipMuxer V16 desktop project.

## Implemented

- Multi-video import
- FFprobe metadata/duration detection
- Timeline ordering
- Add selected / duplicate / delete / move left / move right
- Numeric In/Out trimming
- Split at playhead
- Video preview and seek
- Audio import
- Start/end audio timing
- Automatic audio matching:
  - Duplicate all center clips
  - Choose custom center clips
  - Protected first and last clip
  - Center-only shortening when timeline is too long
- Video sound and added-audio volume controls
- FAST/stream-copy-oriented export pipeline
- EXACT re-encode export
- FFmpeg progress
- Export cancellation
- Project JSON save/share
- Generated SRT approximation from supplied narration text
- Android system TTS preview

## Important native-build requirement

`munim-ffmpeg` contains native FFmpeg code and cannot run in Expo Go. Build a development/preview APK after installing dependencies:

```bash
npm install
npx expo prebuild
npx expo run:android
```

For an APK using EAS:

```bash
npm install
npx eas build -p android --profile preview
```

Expo SDK 57 targets Android API 36 and React Native 0.86.2. The FFmpeg bridge requires a native development build.

## TTS difference from the Windows version

The original desktop version uses `edge-tts`, a Python package. That package cannot simply be bundled into an Expo Android JavaScript runtime. This mobile conversion therefore provides Android system TTS preview and keeps the narration text/SRT workflow local. If exact Edge Neural voices such as `ur-PK-AsadNeural` are required, add a small backend that calls Edge TTS and returns an audio file; the editor already accepts imported/generated audio files.

## Licensing

The FFmpeg dependency used here is GPL-enabled according to its current upstream documentation. Review FFmpeg and dependency licenses before distributing the APK commercially.

## Validation status

The mobile source was statically checked with TypeScript using ES2020/DOM libraries after correcting the original conversion's compile-time issues. Native FFmpeg API usage was cross-checked against the current `munim-ffmpeg` API. The export pipeline was corrected so source audio is built as a separate timeline before mixing narration, avoiding the invalid audio-input mapping in the earlier draft.

A native Android APK cannot be compiled in this analysis environment because the dependency installation/Gradle toolchain is not available here. The first native build should therefore be performed with Node.js, JDK 17 and Android tooling installed, using the commands above.
