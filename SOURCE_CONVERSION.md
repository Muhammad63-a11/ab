# Source conversion notes

The supplied `ClipMuxer_V16` Python/Tkinter app was inspected before conversion.

Original functional areas mapped:
- app/media.py -> native FFprobe/FFmpeg through munim-ffmpeg
- app/exporter.py -> native Android FFmpeg export pipelines
- app/models.py -> TypeScript Clip/TimelineItem types
- app/library.py -> React state library
- app/tts.py -> Android system TTS preview + local SRT approximation
- app/main.py -> React Native mobile UI and dialogs
- project saving -> JSON in Expo document storage

The mobile UI is intentionally touch-first rather than a literal desktop Tkinter clone.
