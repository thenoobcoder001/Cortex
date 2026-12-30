# Third-party notices

Cortex's own source code is under the MIT licence (`LICENSE` in the repository).
The installed app also contains software by others.

## eSpeak NG (GPL-3.0-or-later)

The natural voice uses [phonemizer.js](https://github.com/xenova/phonemizer.js) (Apache-2.0),
which contains eSpeak NG, compiled to WebAssembly. eSpeak NG is free software under the
GNU General Public License, version 3 or later. Because the app ships with it, the packaged
app as a whole is distributed under the terms of that licence. The text is in
`licenses/GPL-3.0`.

- Source of eSpeak NG: https://github.com/espeak-ng/espeak-ng
- Source of phonemizer.js and how it is built: https://github.com/xenova/phonemizer.js
- Source of Cortex: https://github.com/thenoobcoder001/Cortex

It comes without any warranty.

## Other parts of the speech engine

- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime), MIT
- [transcribe-cpp](https://www.npmjs.com/package/transcribe-cpp), MIT
- [Koffi](https://koffi.dev), MIT

## Models downloaded on request

These are not in the installer. Cortex downloads them from huggingface.co when you press
Download in Settings, then Voice.

- [Kokoro 82M](https://huggingface.co/hexgrad/Kokoro-82M) by hexgrad, Apache-2.0
- [Parakeet](https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf) by NVIDIA,
  under the licence on its page

The licences of the npm packages are in their own folders inside the app.
