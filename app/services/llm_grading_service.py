import os
import re
import json
import logging
from typing import Dict, Any, List, Optional
import httpx

logger = logging.getLogger("llm_grading_service")

DEFAULT_MODEL = os.environ.get("LLM_MODEL", "gpt-4o")


def _build_rubric_breakdown(
    max_marks: float,
    suggested_marks: float,
    rationale: str,
    concept_ratio: Optional[float] = None,
    methodology_ratio: Optional[float] = None,
    completeness_ratio: Optional[float] = None,
) -> Dict[str, Any]:
    """Compute structured rubric sub-scores bounded by criterion weights (40/35/25%)."""
    safe_max = max(0.5, float(max_marks or 1.0))
    concept_max = round(safe_max * 0.40, 2)
    methodology_max = round(safe_max * 0.35, 2)
    completeness_max = round(safe_max - concept_max - methodology_max, 2)

    base_ratio = min(1.0, max(0.0, float(suggested_marks) / safe_max))
    c_r = min(1.0, max(0.0, concept_ratio if concept_ratio is not None else base_ratio))
    m_r = min(1.0, max(0.0, methodology_ratio if methodology_ratio is not None else base_ratio))
    k_r = min(1.0, max(0.0, completeness_ratio if completeness_ratio is not None else base_ratio))

    return {
        "concept": round(concept_max * c_r, 2),
        "methodology": round(methodology_max * m_r, 2),
        "completeness": round(completeness_max * k_r, 2),
        "concept_max": concept_max,
        "methodology_max": methodology_max,
        "completeness_max": completeness_max,
        "rationale": rationale,
    }


def _heuristic_evaluate(
    question_text: str,
    model_answer: Optional[str],
    student_answer: str,
    max_marks: float,
) -> Dict[str, Any]:
    """
    Intelligent heuristic fallback evaluator:
    Employed when no external LLM API key is present or when network requests fail.
    Compares student response against model answer concepts and generates structured feedback.
    """
    clean_student = (student_answer or "").strip()
    clean_model = (model_answer or "").strip()

    # Case 1: Empty or trivial answer
    if not clean_student or clean_student.startswith("[") and "error" in clean_student.lower():
        key_missed = [p.strip() for p in re.split(r"[.;\n]", clean_model) if len(p.strip()) > 8] if clean_model else ["Complete solution"]
        return {
            "suggested_marks": 0.0,
            "justification": "Candidate provided no substantive response or text could not be extracted.",
            "key_points_matched": [],
            "key_points_missed": key_missed[:4] if key_missed else ["Detailed explanation"],
            "feedback": "No answer submitted. Please ensure answers are thoroughly provided.",
            "ai_rubric_scores": _build_rubric_breakdown(
                max_marks, 0.0, "No substantive text or diagram content extracted for rubric criteria."
            ),
        }

    # Case 2: No model answer provided in question bank
    if not clean_model:
        word_count = len(clean_student.split())
        ratio = min(1.0, max(0.2, word_count / 50.0))
        suggested = round(max_marks * ratio, 2)
        rationale = f"Evaluated response depth ({word_count} words) against general rubric criteria."
        return {
            "suggested_marks": suggested,
            "justification": f"Evaluated based on answer depth and structure ({word_count} words).",
            "key_points_matched": ["General conceptual structure addressed"],
            "key_points_missed": ["Subject-specific criteria (no model answer configured)"],
            "feedback": "Answer demonstrates effort and structure. Pending final examiner review.",
            "ai_rubric_scores": _build_rubric_breakdown(max_marks, suggested, rationale),
        }

    # Case 3: Model answer present -> compare key concepts and terminology
    # Extract concept tokens (words >= 4 chars, ignoring common stopwords)
    stopwords = {
        "this", "that", "with", "from", "have", "were", "which", "there", "their", "about",
        "would", "these", "other", "could", "should", "where", "while", "after", "before"
    }
    model_tokens = set(
        w.lower() for w in re.findall(r"\b[A-Za-z]{4,}\b", clean_model)
        if w.lower() not in stopwords
    )
    student_tokens = set(
        w.lower() for w in re.findall(r"\b[A-Za-z]{4,}\b", clean_student)
    )

    matched_tokens = model_tokens.intersection(student_tokens)
    missed_tokens = model_tokens.difference(student_tokens)

    # Concept sentences
    model_sentences = [s.strip() for s in re.split(r"[.\n;]", clean_model) if len(s.strip()) > 10]
    matched_points = []
    missed_points = []

    for s in model_sentences:
        s_tokens = set(w.lower() for w in re.findall(r"\b[A-Za-z]{4,}\b", s))
        if s_tokens and len(s_tokens.intersection(student_tokens)) / len(s_tokens) >= 0.4:
            matched_points.append(s)
        else:
            missed_points.append(s)

    # Compute coverage ratio
    if model_tokens:
        coverage = len(matched_tokens) / len(model_tokens)
    else:
        coverage = 0.5

    # Award marks proportionally with a baseline for substantial answers
    fraction = min(1.0, max(0.0, coverage * 1.15))
    suggested = round(max_marks * fraction, 2)

    justification = (
        f"Candidate matched {len(matched_tokens)} of {len(model_tokens)} core key concepts "
        f"({int(coverage * 100)}% conceptual overlap with model answer)."
    )

    if fraction >= 0.8:
        feedback = "Excellent response covering almost all critical points in the model answer."
    elif fraction >= 0.5:
        feedback = "Good response with several key concepts identified, but some essential details were omitted."
    else:
        feedback = "Basic response provided. Key theoretical details and specific terms were missed."

    return {
        "suggested_marks": suggested,
        "justification": justification,
        "key_points_matched": matched_points[:4] if matched_points else list(matched_tokens)[:4],
        "key_points_missed": missed_points[:4] if missed_points else list(missed_tokens)[:4],
        "feedback": feedback,
        "ai_rubric_scores": _build_rubric_breakdown(
            max_marks,
            suggested,
            justification,
            concept_ratio=min(1.0, coverage * 1.15),
            methodology_ratio=min(1.0, len(matched_points) / max(1, len(model_sentences))) if model_sentences else fraction,
            completeness_ratio=fraction,
        ),
    }


def evaluate_subjective_answer(
    question_text: str,
    model_answer: Optional[str],
    student_answer: str,
    max_marks: float,
) -> Dict[str, Any]:
    """
    Main entry point for subjective AI grading.
    Attempts GPT-4o / LLM API call if API key is present in environment;
    gracefully falls back to heuristic evaluation if key is missing or call fails.
    """
    api_key = (
        os.environ.get("OPENAI_API_KEY")
        or os.environ.get("LLM_API_KEY")
        or os.environ.get("GEMINI_API_KEY")
    )

    # If no API key configured, use intelligent heuristic evaluation
    if not api_key:
        logger.debug("No external LLM API key configured. Using heuristic evaluation engine.")
        return _heuristic_evaluate(question_text, model_answer, student_answer, max_marks)

    # Attempt calling OpenAI GPT-4o
    try:
        system_prompt = (
            "You are an expert academic examiner. Grade the candidate's answer against the question and model answer.\n"
            "Return strictly valid JSON with the following schema:\n"
            "{\n"
            '  "suggested_marks": <float between 0.0 and max_marks>,\n'
            '  "justification": "<brief explanation of why this score was awarded>",\n'
            '  "key_points_matched": ["<point 1>", "<point 2>"],\n'
            '  "key_points_missed": ["<missed point 1>", "<missed point 2>"],\n'
            '  "feedback": "<constructive guidance for the candidate>"\n'
            "}"
        )

        user_content = (
            f"Question: {question_text}\n"
            f"Maximum Marks: {max_marks}\n"
            f"Model Answer: {model_answer or 'None provided'}\n"
            f"Candidate Answer: {student_answer or 'None'}\n"
        )

        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": DEFAULT_MODEL,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_content},
            ],
            "response_format": {"type": "json_object"},
            "temperature": 0.2,
        }

        with httpx.Client(timeout=15.0) as client:
            resp = client.post("https://api.openai.com/v1/chat/completions", headers=headers, json=payload)
            if resp.status_code == 200:
                result_json = resp.json()
                raw_text = result_json["choices"][0]["message"]["content"]
                parsed = json.loads(raw_text)

                suggested = float(parsed.get("suggested_marks", 0.0))
                # Bound suggested marks between 0.0 and max_marks
                suggested = min(max_marks, max(0.0, suggested))

                return {
                    "suggested_marks": round(suggested, 2),
                    "justification": str(parsed.get("justification", "")),
                    "key_points_matched": list(parsed.get("key_points_matched", [])),
                    "key_points_missed": list(parsed.get("key_points_missed", [])),
                    "feedback": str(parsed.get("feedback", "")),
                    "ai_rubric_scores": parsed.get("ai_rubric_scores")
                    or _build_rubric_breakdown(max_marks, suggested, str(parsed.get("justification", ""))),
                }
            else:
                logger.warning(f"OpenAI API returned error {resp.status_code}: {resp.text}")
    except Exception as exc:
        logger.warning(f"Failed to call external LLM API: {exc}")

    # Fallback to heuristic evaluation on any error
    return _heuristic_evaluate(question_text, model_answer, student_answer, max_marks)
