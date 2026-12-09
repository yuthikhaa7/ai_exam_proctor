import os
import logging
from typing import Dict, Any
from PIL import Image

logger = logging.getLogger("ocr_service")

# Try importing pytesseract
try:
    import pytesseract
    PYTESSERACT_AVAILABLE = True
except ImportError:
    PYTESSERACT_AVAILABLE = False


def extract_text_from_image(image_path: str) -> Dict[str, Any]:
    """
    Extract text from handwritten or typed answer image:
    - Validates file existence and Pillow image readability.
    - Runs Tesseract OCR if available on the system.
    - Gracefully handles OCR engine missing or unreadable images.
    - Preserves original image and returns detailed extraction metadata.
    """
    if not image_path or not os.path.isfile(image_path):
        return {
            "success": False,
            "text": "",
            "method": "none",
            "message": "Image file does not exist on disk",
        }

    try:
        with Image.open(image_path) as img:
            # Basic validation
            img.verify()
        
        # Re-open for OCR processing (verify closes stream in some Pillow versions)
        with Image.open(image_path) as img:
            if not PYTESSERACT_AVAILABLE:
                return {
                    "success": False,
                    "text": "[OCR unavailable: pytesseract library not installed - routed to examiner review]",
                    "method": "unavailable",
                    "message": "pytesseract not installed",
                }

            try:
                # Attempt OCR with standard English language config
                extracted = pytesseract.image_to_string(img, lang="eng", timeout=10)
                clean_text = extracted.strip()
                if clean_text:
                    return {
                        "success": True,
                        "text": clean_text,
                        "method": "tesseract",
                        "message": "Text successfully extracted from image",
                    }
                else:
                    return {
                        "success": True,
                        "text": "[Image contains no legible printed or handwritten text detected]",
                        "method": "tesseract_empty",
                        "message": "No text detected in image",
                    }
            except pytesseract.TesseractNotFoundError:
                logger.info("Tesseract binary not installed on host. Routing image directly to examiner.")
                return {
                    "success": False,
                    "text": "[OCR engine not found on system - handwritten image preserved for direct examiner grading]",
                    "method": "fallback_tesseract_missing",
                    "message": "Tesseract executable not found",
                }
            except Exception as e:
                logger.warning(f"Tesseract OCR processing failed for {image_path}: {e}")
                return {
                    "success": False,
                    "text": f"[OCR extraction error: {str(e)} - routed for manual examiner review]",
                    "method": "error",
                    "message": str(e),
                }

    except Exception as exc:
        logger.error(f"Cannot open image {image_path}: {exc}")
        return {
            "success": False,
            "text": "[Unreadable or corrupted image file - manual examiner review required]",
            "method": "corrupted",
            "message": str(exc),
        }
