import cv2
import numpy as np

from lensmon_ai.tamper import TamperAnalyzer


def scene(seed: int = 1) -> np.ndarray:
    rng = np.random.default_rng(seed)
    img = np.full((360, 640, 3), 90, np.uint8)
    for _ in range(60):
        x, y = rng.integers(0, 600), rng.integers(0, 330)
        cv2.rectangle(img, (int(x), int(y)), (int(x + rng.integers(10, 80)), int(y + rng.integers(10, 60))), tuple(int(v) for v in rng.integers(0, 255, 3)), -1)
    for _ in range(40):
        cv2.line(img, tuple(int(v) for v in rng.integers(0, 640, 2)), tuple(int(v) for v in rng.integers(0, 360, 2)), (255, 255, 255), 2)
    return img


def warmed(seed: int = 1) -> TamperAnalyzer:
    a = TamperAnalyzer(warmup_frames=10)
    base = scene(seed)
    for _ in range(12):
        noisy = cv2.add(base, np.random.default_rng(_).integers(0, 6, base.shape, dtype=np.uint8))
        a.analyse(noisy)
    assert a.ready
    return a


def test_normal_frames_and_lighting_change_are_not_tamper():
    a = warmed()
    assert a.analyse(scene(1)).condition is None
    darker = cv2.convertScaleAbs(scene(1), alpha=0.55, beta=0)  # lights dimmed
    assert a.analyse(darker).condition is None


def test_covered_defocused_moved_obstructed():
    a = warmed()
    assert a.analyse(np.zeros((360, 640, 3), np.uint8)).condition == "covered"
    assert a.analyse(np.full((360, 640, 3), 200, np.uint8)).condition == "covered"   # e.g. hand or paper over lens
    assert a.analyse(cv2.GaussianBlur(scene(1), (0, 0), 9)).condition == "defocused"
    assert a.analyse(scene(7)).condition == "moved"
    half = scene(1)
    half[:, :340] = (128, 128, 128)
    assert a.analyse(half).condition == "obstructed"
    assert a.analyse(scene(1)).condition is None


def test_covered_detected_even_before_warmup():
    assert TamperAnalyzer().analyse(np.zeros((90, 160, 3), np.uint8)).condition == "covered"


def test_on_a_real_photo():
    from pathlib import Path
    img = cv2.resize(cv2.imread(str(Path(__file__).parent / "data" / "dog.jpg")), (640, 480))
    a = TamperAnalyzer(warmup_frames=10)
    rng = np.random.default_rng(0)
    for _ in range(12):
        a.analyse(cv2.add(img, rng.integers(0, 8, img.shape, dtype=np.uint8)))
    assert a.analyse(img).condition is None
    assert a.analyse(cv2.convertScaleAbs(img, alpha=0.6, beta=-10)).condition is None  # dusk
    assert a.analyse(cv2.convertScaleAbs(img, alpha=1.3, beta=20)).condition is None   # lights on
    assert a.analyse(cv2.GaussianBlur(img, (0, 0), 8)).condition == "defocused"
    assert a.analyse(cv2.flip(img, 1)).condition == "moved"
    blocked = img.copy(); blocked[:, :400] = (60, 60, 60)
    assert a.analyse(blocked).condition == "obstructed"
    assert a.analyse(np.full_like(img, 15)).condition == "covered"
