# Bundled UltraFace RFB-640

`version-RFB-640.onnx` is a regular Git blob, bundled with the application. No model download, Python, player, or GPU is required at runtime.

The pinned source, exact size, SHA256 and input contract are recorded in `model-manifest.json`. The model comes from [ONNX Model Zoo](https://github.com/onnx/models/tree/4c46cd00fbdb7cd30b6c1c17ab54f2e1f4f7b177/validated/vision/body_analysis/ultraface), which identifies UltraFace as MIT-licensed. `LICENSE` preserves the [original author's license](https://github.com/Linzaer/Ultra-Light-Fast-Generic-Face-Detector-1MB/blob/master/LICENSE).

Inference uses RGB float32 `[1,3,480,640]`, `(pixel - 127) / 128`, and the exported model's scores/boxes followed by hard NMS. These dimensions describe model input, independently of the 640px short-edge extracted images and the 480×480 Reel output.

Run `bun run verify:material-understanding-face-offline` to verify the actual model without network access. Updating the weights or preprocessing requires updating the manifest and the face capability profile.
