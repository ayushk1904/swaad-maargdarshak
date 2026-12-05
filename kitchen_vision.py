"""Detect kitchen items in an image or webcam feed using Google OWLv2.

Install the packages in requirements.txt, then run:
    python kitchen_vision.py --camera 0 --json inventory.json
    python kitchen_vision.py --image counter.jpg --output detected.jpg --json inventory.json

Import KitchenDetector and build_inventory to use the detector from another Python app.
The model downloads on first use. Inference runs locally.
"""

from __future__ import annotations

import argparse
import json
import sys
import base64
import binascii
import io
import os
import time
from collections import Counter
from dataclasses import asdict, dataclass
from pathlib import Path
from tempfile import NamedTemporaryFile

MODEL_ID = "google/owlv2-base-patch16-ensemble"

KITCHEN_ITEMS = {
    "ingredient": (
        "onion", "tomato", "potato", "carrot", "garlic bulb", "ginger root",
        "green chilli", "red chilli", "dried red chilli", "bell pepper", "cucumber",
        "eggplant", "cauliflower", "cabbage", "broccoli", "spinach leaves",
        "fresh coriander leaves", "mint leaves", "curry leaves", "okra", "green peas",
        "green beans", "mushroom", "lemon", "lime", "coconut", "banana", "apple",
        "egg", "sliced bread", "paneer cubes", "tofu cubes", "uncooked rice",
        "dry pasta", "chickpeas", "red lentils", "cumin seeds", "turmeric root",
        "cinnamon stick", "cardamom pods", "whole black peppercorns",
    ),
    "pantry_container": (
        "cooking oil bottle", "milk carton", "flour bag", "salt shaker",
        "spice jar", "yogurt tub", "butter package",
    ),
    "utensil": (
        "kitchen knife", "cutting board", "spatula", "ladle", "whisk", "kitchen tongs",
        "spoon", "fork", "vegetable peeler", "box grater", "rolling pin", "sieve",
        "colander", "measuring cup", "mixing bowl", "plate", "drinking glass",
        "mortar and pestle", "kitchen scissors",
    ),
    "cookware": (
        "frying pan", "saucepan", "cooking pot", "pressure cooker", "wok",
        "cast iron tawa", "pot lid", "baking tray", "steamer basket",
    ),
    "appliance": (
        "gas stove", "induction cooktop", "blender", "mixer grinder", "rice cooker",
        "microwave oven", "electric kettle", "oven", "kitchen scale",
    ),
}

COLORS = {
    "ingredient": (60, 220, 80),
    "pantry_container": (70, 220, 240),
    "utensil": (255, 200, 80),
    "cookware": (70, 155, 255),
    "appliance": (225, 145, 220),
}


@dataclass(frozen=True)
class Detection:
    label: str
    category: str
    score: float
    box_xyxy: tuple[int, int, int, int]
    alternatives: tuple[str, ...] = ()


def item_catalog() -> dict[str, str]:
    return {item: category for category, items in KITCHEN_ITEMS.items() for item in items}


def build_inventory(detections: list[Detection]) -> list[dict]:
    counts = Counter((item.category, item.label) for item in detections)
    return [
        {"label": label, "category": category, "visible_count": count}
        for (category, label), count in sorted(counts.items())
    ]


class KitchenDetector:
    def __init__(
        self,
        items: dict[str, str] | None = None,
        *,
        device: str = "auto",
        threshold: float = 0.25,
        model_id: str = MODEL_ID,
    ):
        import torch
        from torchvision.ops import nms
        from transformers import Owlv2ForObjectDetection, Owlv2Processor

        if not 0 < threshold <= 1:
            raise ValueError("threshold must be greater than 0 and at most 1")
        items = item_catalog() if items is None else dict(items)
        if not items or any(not label.strip() or category not in COLORS for label, category in items.items()):
            raise ValueError(f"Provide item names with these categories: {', '.join(COLORS)}")
        if device == "auto":
            device = "cuda" if torch.cuda.is_available() else "cpu"
        if device == "cuda" and not torch.cuda.is_available():
            raise ValueError("CUDA is unavailable. Install CUDA-enabled PyTorch or use --device cpu.")
        self.device = torch.device(device)
        self.threshold = threshold
        self.model_id = model_id
        self.items = items
        self.torch = torch
        self.nms = nms
        self.processor = Owlv2Processor.from_pretrained(model_id, use_fast=False)
        self.model = Owlv2ForObjectDetection.from_pretrained(
            model_id, use_safetensors=True
        ).to(self.device).eval()
        self.prompt_to_label = {f"a photo of {label}": label for label in items}
        self.text_labels = [list(self.prompt_to_label)]

    def detect(self, frame_bgr) -> list[Detection]:
        """Accept an OpenCV BGR frame and return detections in its pixel coordinates."""
        import cv2
        from PIL import Image

        if frame_bgr is None or frame_bgr.ndim != 3 or frame_bgr.shape[2] != 3 or not frame_bgr.size:
            raise ValueError("Expected a nonempty BGR image with three channels.")

        height, width = frame_bgr.shape[:2]
        side = max(height, width)
        # Keep the original aspect ratio and make coordinates independent of processor padding.
        square = cv2.copyMakeBorder(
            frame_bgr, 0, side - height, 0, side - width,
            cv2.BORDER_CONSTANT, value=(128, 128, 128),
        )
        image = Image.fromarray(cv2.cvtColor(square, cv2.COLOR_BGR2RGB))
        inputs = self.processor(text=self.text_labels, images=image, return_tensors="pt")
        inputs = {key: tensor.to(self.device) for key, tensor in inputs.items()}

        with self.torch.inference_mode():
            outputs = self.model(**inputs)
            result = self.processor.post_process_grounded_object_detection(
                outputs=outputs, target_sizes=[(side, side)], threshold=self.threshold,
                text_labels=self.text_labels,
            )[0]
            boxes = result["boxes"].detach().cpu()
            scores = result["scores"].detach().cpu()
            if not len(boxes):
                return []

            boxes[:, 0::2].clamp_(0, width)
            boxes[:, 1::2].clamp_(0, height)
            valid = (boxes[:, 2] - boxes[:, 0] >= 2) & (boxes[:, 3] - boxes[:, 1] >= 2)
            valid_indices = valid.nonzero(as_tuple=True)[0]
            # A high-overlap box with a competing label usually describes the same object.
            kept = self.nms(boxes[valid], scores[valid], iou_threshold=0.65)
            indices = valid_indices[kept][:100].tolist()

        detections = []
        for index in indices:
            label = self.prompt_to_label[result["text_labels"][index]]
            # Preserve competing high-overlap labels for the assistant to clarify.
            alternatives = set()
            box = boxes[index]
            for other in valid_indices.tolist():
                if other == index or float(scores[other]) < float(scores[index]) * 0.8:
                    continue
                other_label = self.prompt_to_label[result['text_labels'][other]]
                if other_label == label:
                    continue
                other_box = boxes[other]
                intersection = (self.torch.minimum(box[2:], other_box[2:]) - self.torch.maximum(box[:2], other_box[:2])).clamp(min=0).prod()
                union = (box[2:] - box[:2]).prod() + (other_box[2:] - other_box[:2]).prod() - intersection
                if float(intersection / union.clamp(min=1)) > 0.65:
                    alternatives.add(other_label)
            detections.append(Detection(
                label=label,
                category=self.items[label],
                score=round(float(scores[index]), 4),
                box_xyxy=tuple(round(value) for value in boxes[index].tolist()),
                alternatives=tuple(sorted(alternatives))[:3],
            ))
        return detections


def annotate(frame, detections: list[Detection]):
    import cv2

    output = frame.copy()
    height, width = output.shape[:2]
    scale = max(0.45, min(1.0, width / 1500))
    for item in reversed(detections):
        x1, y1, x2, y2 = item.box_xyxy
        x2, y2 = min(x2, width - 1), min(y2, height - 1)
        color = COLORS[item.category]
        cv2.rectangle(output, (x1, y1), (x2, y2), color, 2)
        caption = f"{item.label} {item.score:.2f}"
        (text_width, text_height), baseline = cv2.getTextSize(
            caption, cv2.FONT_HERSHEY_SIMPLEX, scale, 1
        )
        left = max(0, min(x1, width - text_width - 8))
        bottom = min(height - 1, max(y1, text_height + baseline + 6))
        top = max(0, bottom - text_height - baseline - 6)
        cv2.rectangle(output, (left, top), (min(width - 1, left + text_width + 8), bottom), color, -1)
        cv2.putText(output, caption, (left + 4, bottom - baseline - 2),
                    cv2.FONT_HERSHEY_SIMPLEX, scale, (15, 15, 15), 1, cv2.LINE_AA)
    return output


def result_payload(frame, detections: list[Detection], detector: KitchenDetector) -> dict:
    height, width = frame.shape[:2]
    return {
        "model": detector.model_id,
        "threshold": detector.threshold,
        "width": width,
        "height": height,
        "items": build_inventory(detections),
        "detections": [asdict(item) for item in detections],
        "capturedAt": int(time.time() * 1000),
        "notice": "Model candidates, not verified identities. Scores are not calibrated probabilities.",
    }


def publish_json(path: Path, payload: dict) -> None:
    """Replace the latest snapshot after it has been fully written."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as f:
            temporary = Path(f.name)
            json.dump(payload, f, indent=2, ensure_ascii=False)
            f.write("\n")
        temporary.replace(path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def scan_image(args, detector: KitchenDetector, frame) -> None:
    import cv2

    detections = detector.detect(frame)
    payload = result_payload(frame, detections, detector)
    if args.json:
        publish_json(args.json, payload)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        ok, encoded = cv2.imencode(args.output.suffix.lower(), annotate(frame, detections))
        if not ok:
            raise OSError(f"Could not encode {args.output}")
        args.output.write_bytes(encoded.tobytes())
    print(json.dumps(payload, indent=2, ensure_ascii=False))


def scan_camera(args, detector: KitchenDetector, capture) -> None:
    import cv2

    window = "Kitchen Vision - press Q or Esc to quit"
    last_items = None
    try:
        while True:
            ok, frame = capture.read()
            if not ok:
                raise OSError("The camera stopped returning frames.")
            detections = detector.detect(frame)
            payload = result_payload(frame, detections, detector)
            if args.json:
                publish_json(args.json, payload)
            if payload["items"] != last_items:
                summary = ", ".join(f"{item['label']} x{item['visible_count']}" for item in payload["items"])
                print(summary or "No kitchen items detected", flush=True)
                last_items = payload["items"]
            cv2.imshow(window, annotate(frame, detections))
            if cv2.waitKey(1) & 0xFF in (ord("q"), ord("Q"), 27):
                break
            if cv2.getWindowProperty(window, cv2.WND_PROP_VISIBLE) < 1:
                break
    finally:
        cv2.destroyAllWindows()


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--image", type=Path, help="Image to scan.")
    source.add_argument("--camera", type=int, default=0, help="Webcam index, default 0.")
    source.add_argument("--worker", action="store_true", help="Serve browser frames over JSON lines on stdin/stdout; never opens a webcam.")
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    parser.add_argument("--threshold", type=float, default=0.25, help="Detection score threshold (not an accuracy percentage).")
    parser.add_argument("--output", type=Path, help="Write an annotated .jpg or .png in image mode.")
    parser.add_argument("--json", type=Path, help="Write the latest detections and inventory as JSON.")
    parser.add_argument("--items", help="Comma-separated item names to search for instead of the whole catalog.")
    parser.add_argument("--add-item", action="append", default=[], metavar="NAME=CATEGORY",
                        help=f"Add a custom item. Categories: {', '.join(COLORS)}.")
    parser.add_argument("--list-items", action="store_true", help="Print the active catalog and exit.")
    args = parser.parse_args()

    if not 0 < args.threshold <= 1:
        parser.error("--threshold must be greater than 0 and at most 1")
    if args.camera < 0:
        parser.error("--camera must be a nonnegative index")
    if args.output and (args.image is None or args.output.suffix.lower() not in {".png", ".jpg", ".jpeg"}):
        parser.error("--output requires --image and a .png, .jpg, or .jpeg filename")
    paths = [path.resolve() for path in (args.image, args.output, args.json) if path is not None]
    if len(paths) != len(set(paths)):
        parser.error("--image, --output, and --json must use different paths")

    items = item_catalog()
    for entry in args.add_item:
        label, _, category = (part.strip().lower() for part in entry.partition("="))
        if not label or category not in COLORS:
            parser.error(f"Invalid --add-item {entry!r}. Use NAME=CATEGORY with {', '.join(COLORS)}.")
        items[label] = category
    if args.items is not None:
        selected = list(dict.fromkeys(name.strip().lower() for name in args.items.split(",") if name.strip()))
        if not selected:
            parser.error("--items requires at least one name")
        unknown = [name for name in selected if name not in items]
        if unknown:
            parser.error(f"Unknown items: {', '.join(unknown)}. Use --list-items or --add-item.")
        items = {name: items[name] for name in selected}
    return args, items


def decode_browser_frame(image_data: str):
    """Decode bounded JPEG/PNG data without opening files, URLs or a host camera."""
    import cv2
    import numpy as np
    from PIL import Image, ImageOps

    if not isinstance(image_data, str) or len(image_data) > 6_000_000:
        raise ValueError('Send a JPEG or PNG frame smaller than 4 MB.')
    header, separator, encoded = image_data.partition(',')
    if not separator or header not in {'data:image/jpeg;base64', 'data:image/png;base64'}:
        raise ValueError('Expected a base64 JPEG or PNG frame.')
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise ValueError('Invalid base64 camera frame.') from exc
    if not raw or len(raw) > 4_000_000:
        raise ValueError('Invalid camera frame size.')
    with Image.open(io.BytesIO(raw)) as image:
        if image.width * image.height > 12_000_000 or image.format not in {'JPEG', 'PNG'}:
            raise ValueError('Send a JPEG or PNG frame with at most 12 megapixels.')
        image = ImageOps.exif_transpose(image).convert('RGB')
        image.thumbnail((1600, 1600))
        return cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR)


def serve_worker(args, items) -> int:
    """One model, serial inference, structured output only; diagnostics go to stderr."""
    from contextlib import redirect_stdout

    def emit(payload):
        print(json.dumps(payload, ensure_ascii=False), flush=True)

    with redirect_stdout(sys.stderr):
        detector = KitchenDetector(items, device=args.device, threshold=args.threshold,
                                  model_id=os.environ.get('KITCHEN_VISION_MODEL', MODEL_ID))
    emit({'type': 'ready', 'model': detector.model_id, 'device': str(detector.device), 'threshold': detector.threshold})
    for line in sys.stdin:
        request = {}
        try:
            if len(line) > 6_100_000:
                raise ValueError('Camera request is too large.')
            request = json.loads(line)
            if not isinstance(request, dict) or not isinstance(request.get('id'), str):
                raise ValueError('Expected a camera request object with an id.')
            started = time.monotonic()
            with redirect_stdout(sys.stderr):
                frame = decode_browser_frame(request.get('imageData'))
                detections = detector.detect(frame)
                payload = result_payload(frame, detections, detector)
            payload['inferenceMs'] = round((time.monotonic() - started) * 1000)
            emit({'id': request['id'], 'type': 'result', 'result': payload})
        except Exception as exc:
            print(f'Kitchen frame failed: {type(exc).__name__}: {exc}', file=sys.stderr)
            emit({'id': request.get('id') if isinstance(request, dict) else None, 'type': 'error', 'message': 'Could not analyze this frame. Show a clear JPEG/PNG image and try again.'})
    return 0


def main() -> int:
    args, items = parse_args()
    if args.list_items:
        for name, category in items.items():
            print(f"{name}\t{category}")
        return 0

    capture = None
    try:
        # Application entry point only: use OS-managed CAs for secure model downloads.
        # Importing KitchenDetector as a library does not modify global SSL behavior.
        import truststore
        truststore.inject_into_ssl()
        if args.worker:
            return serve_worker(args, items)
        import cv2
        import numpy as np
        from PIL import Image, ImageOps

        if args.image is not None:
            with Image.open(args.image) as image:
                rgb = np.asarray(ImageOps.exif_transpose(image).convert("RGB"))
            frame = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        else:
            capture = cv2.VideoCapture(args.camera)
            if not capture.isOpened():
                raise OSError(f"Could not open camera {args.camera}. Check camera access or try --camera 1.")

        print("Loading OWLv2. The first run downloads the model weights.", file=sys.stderr)
        detector = KitchenDetector(items, device=args.device, threshold=args.threshold)
        print(f"Searching for {len(items)} item types on {detector.device}.", file=sys.stderr)
        if args.image is not None:
            scan_image(args, detector, frame)
        else:
            scan_camera(args, detector, capture)
        return 0
    except ImportError as exc:
        print(f"Missing dependency: {exc}. Install the packages in requirements.txt.", file=sys.stderr)
        return 1
    except (OSError, ValueError, RuntimeError) as exc:
        print(f"Kitchen Vision: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130
    finally:
        if capture is not None:
            capture.release()


if __name__ == "__main__":
    raise SystemExit(main())
