# tinyasr

`src/features/dictation/tinyasr.wasm` is `web/tinyasr.wasm` of https://github.com/dkaraush/tinyasr at commit
`c2e03f26442ab2e4b9e14c3919a85eede2f86d84`, unmodified, under the Apache License 2.0 (LICENSE beside this file).

The speech model is not in this repository. The browser downloads it on first use from
https://huggingface.co/TelegramMessenger/TinyASR (Apache License 2.0), pinned in
`src/features/dictation/speech-model-files.ts`. It was trained mainly on YODAS v3 (CC BY 3.0). Voice activity
detection is Silero VAD (MIT).
