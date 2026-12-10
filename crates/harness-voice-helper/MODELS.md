# Models used by the voice helper

The `harness-voice` helper does not contain these models. Harness downloads them after the user agrees, from the pinned URLs in `crates/harness-voice/src/models.rs`, and checks each file's sha256.

| Model                                           | Files                                                                   | Source                                                                                                                                                                                                                  | License                                                   |
| ----------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Parakeet TDT 0.6B v3 (NVIDIA), int8 ONNX export | `encoder-model.int8.onnx`, `decoder_joint-model.int8.onnx`, `vocab.txt` | [istupakov/parakeet-tdt-0.6b-v3-onnx](https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx) at commit `8f23f0c`, converted from [nvidia/parakeet-tdt-0.6b-v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) | [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/) |
| Silero VAD v5                                   | `silero_vad.onnx`                                                       | [snakers4/silero-vad](https://github.com/snakers4/silero-vad) at commit `446da2a`                                                                                                                                       | MIT                                                       |

Attribution: "Parakeet TDT 0.6B v3" by NVIDIA, licensed under CC-BY-4.0. The ONNX export by istupakov is used without changes.

The tests use WAV files in `crates/harness-voice/tests/fixtures/`. They were made with macOS `say` from made-up text.
