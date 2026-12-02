import cv2
import numpy as np


def rotate_bgr_clockwise(img: np.ndarray, deg: int) -> np.ndarray:
    """Rotate a BGR image clockwise by 0, 90, 180, or 270 degrees."""
    norm = deg % 360
    if norm == 90:
        return cv2.rotate(img, cv2.ROTATE_90_CLOCKWISE)
    if norm == 180:
        return cv2.rotate(img, cv2.ROTATE_180)
    if norm == 270:
        return cv2.rotate(img, cv2.ROTATE_90_COUNTERCLOCKWISE)
    return img


def deskew_bgr(img: np.ndarray, skew_deg: float) -> np.ndarray:
    """Deskew a BGR image for small tilt angles (0.4 to 10.0 degrees)."""
    if abs(skew_deg) < 0.4 or abs(skew_deg) > 10.0:
        return img
    h, w = img.shape[:2]
    matrix = cv2.getRotationMatrix2D((w / 2.0, h / 2.0), skew_deg, 1.0)
    return cv2.warpAffine(
        img,
        matrix,
        (w, h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(255, 255, 255),
    )
