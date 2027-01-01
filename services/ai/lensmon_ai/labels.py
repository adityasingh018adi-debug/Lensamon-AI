"""COCO class names (the label set YOLOX was trained on) and the groups rules use."""
COCO = [
    "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck", "boat", "traffic light",
    "fire hydrant", "stop sign", "parking meter", "bench", "bird", "cat", "dog", "horse", "sheep", "cow",
    "elephant", "bear", "zebra", "giraffe", "backpack", "umbrella", "handbag", "tie", "suitcase", "frisbee",
    "skis", "snowboard", "sports ball", "kite", "baseball bat", "baseball glove", "skateboard", "surfboard",
    "tennis racket", "bottle", "wine glass", "cup", "fork", "knife", "spoon", "bowl", "banana", "apple",
    "sandwich", "orange", "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair", "couch",
    "potted plant", "bed", "dining table", "toilet", "tv", "laptop", "mouse", "remote", "keyboard", "cell phone",
    "microwave", "oven", "toaster", "sink", "refrigerator", "book", "clock", "vase", "scissors", "teddy bear",
    "hair drier", "toothbrush",
]
PERSON = {"person"}
VEHICLE = {"car", "motorcycle", "bus", "truck"}
# Classes the service keeps at all; everything else is dropped right after inference.
TRACKED = PERSON | VEHICLE | {"bicycle"}

# Default classes per rule type (a rule may narrow them with object_classes).
DEFAULT_CLASSES = {
    "person": PERSON,
    "intrusion": PERSON,
    "loitering": PERSON,
    "people_count": PERSON,
    "ppe": PERSON,
    "vehicle": VEHICLE,
    "object": TRACKED,
}
