# Koma Studio components

`contours.py` and `bubbles.py` are adapted from the Koma Studio bubble contour extractor and YOLO mask decoder at revision [6fce65e](https://github.com/klaus-2/koma-studio/tree/6fce65e76e777755b2fc52eefe5f06b691d0fb0c/packages/mini-backend/models/detection/bubble). The original MIT notice is included in this directory. The extraction code supports Python 3.10+ and the decoder uses an injected CPU session. Empty segmentation predictions are discarded.

The other ONNX adapters use the model contracts and assets documented by Koma Studio for its split detector, Comic Text Mask, and LaMa FP32. Model weights have their own terms. See the upstream model cards in [the setup instructions](../../README.md).
