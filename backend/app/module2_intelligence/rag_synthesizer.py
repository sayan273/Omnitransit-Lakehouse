"""Multi-document, token-grounded compliance / advisory synthesizer (extractive + cited).

Grounding score = support x coverage
  support  = mean over answer sentences of (content tokens found in the *cited* passage / content tokens)
  coverage = fraction of the *original* query's content tokens (that exist in the knowledge base) present in the cited evidence
"""
from __future__ import annotations

import re

from ..config import settings
from .dpr_qdrant import tokenize


def _sentences(text: str) -> list[str]:
    return [s.strip() for s in re.split(r"(?<=[\.\;])\s+", text) if len(s.strip()) > 25]


def synthesize(query: str, passages: list[dict], max_docs: int = 4) -> dict:
    q = set(tokenize(query))
    lines: list[dict] = []
    for n, p in enumerate(passages[:max_docs], start=1):
        sents = _sentences(p["text"])
        if not sents:
            continue
        scored = sorted(((len(q & set(tokenize(s))) / (1 + 0.02 * len(tokenize(s))), s) for s in sents), reverse=True)
        top = [s for sc, s in scored[:2] if sc > 0] or [scored[0][1]]
        for s in top[:2]:
            lines.append({"text": s, "cite": n, "passage_id": p["id"], "section": f"{p['source']} {p['section']}"})
    answer = "\n".join(f"- {l['text']} [{l['cite']}]" for l in lines)
    return {
        "answer": answer,
        "sentences": lines,
        "generator": "local-extractive",
        "citations": [
            {"n": n, "id": p["id"], "source": p["source"], "section": p["section"], "title": p["title"]}
            for n, p in enumerate(passages[:max_docs], start=1)
        ],
    }


# ----------------------------------------------------------------- optional Groq LLM synthesis
GROQ_SYSTEM = (
    "You are a hazmat / fleet compliance assistant. Answer ONLY from the numbered passages provided. "
    "Write 3-6 short bullet lines, each starting with '- ' and ending with the supporting passage number in "
    "square brackets, e.g. [2]. Reuse the passages' own wording; do not add facts that are not in the passages. "
    "If the passages do not answer the question, say so in one bullet."
)


def groq_synthesize(query: str, passages: list[dict], max_docs: int = 4) -> tuple[dict | None, str | None]:
    """One REST call to Groq (llama-3.3-70b-versatile). Returns (synth, None) or (None, failure_reason)."""
    if not settings.groq_api_key:
        return None, "GROQ_API_KEY not set"
    import httpx

    docs = passages[:max_docs]
    ctx = "\n\n".join(f"[{n}] ({p['source']} {p['section']}) {p['title']}: {p['text']}" for n, p in enumerate(docs, start=1))
    try:
        r = httpx.post(
            settings.groq_url,
            headers={"Authorization": f"Bearer {settings.groq_api_key}", "Content-Type": "application/json"},
            json={
                "model": settings.groq_model,
                "temperature": 0.1,
                "max_tokens": 450,
                "messages": [
                    {"role": "system", "content": GROQ_SYSTEM},
                    {"role": "user", "content": f"Passages:\n{ctx}\n\nQuestion: {query}"},
                ],
            },
            timeout=settings.groq_timeout_s,
        )
        r.raise_for_status()
        content = r.json()["choices"][0]["message"]["content"]
    except Exception as e:  # noqa: BLE001 - network, quota, bad key, malformed body ...
        return None, f"groq call failed: {type(e).__name__}"
    toks_of = [set(tokenize(p["text"] + " " + p["title"])) for p in docs]
    lines: list[dict] = []
    for raw in content.splitlines():
        cites = [int(c) for c in re.findall(r"\[(\d+)\]", raw) if 1 <= int(c) <= len(docs)]
        text = re.sub(r"\s*\[\d+\]", "", raw).lstrip("-*• ").strip()
        if not cites or len(text) < 10:
            continue
        st = set(tokenize(text))
        n = max(cites, key=lambda c: len(st & toks_of[c - 1]))  # cite the listed passage that best supports the line
        p = docs[n - 1]
        lines.append({"text": text, "cite": n, "passage_id": p["id"], "section": f"{p['source']} {p['section']}"})
    if not lines:
        return None, "groq answer had no cited lines"
    return {
        "answer": "\n".join(f"- {l['text']} [{l['cite']}]" for l in lines),
        "sentences": lines,
        "generator": f"groq:{settings.groq_model}",
        "citations": [
            {"n": n, "id": p["id"], "source": p["source"], "section": p["section"], "title": p["title"]}
            for n, p in enumerate(docs, start=1)
        ],
    }, None


def grounding_score(query: str, synth: dict, passages: list[dict], max_docs: int = 4) -> dict:
    cited = {n: set(tokenize(p["text"] + " " + p["title"])) for n, p in enumerate(passages[:max_docs], start=1)}
    sents = synth["sentences"]
    if not sents:
        return {"score": 0.0, "support": 0.0, "coverage": 0.0}
    sup = []
    for s in sents:
        toks = set(tokenize(s["text"]))
        sup.append(len(toks & cited[s["cite"]]) / max(len(toks), 1))
    support = sum(sup) / len(sup)
    evidence = set().union(*(cited[s["cite"]] for s in sents))
    qt_all = set(tokenize(query))
    # Terms that appear nowhere in the knowledge base cannot be grounded by any retrieval; they are
    # reported as `unmatched_terms` instead of silently capping the score.
    vocab = _vocab()
    qt = {t for t in qt_all if t in vocab}
    coverage = len(qt & evidence) / max(len(qt), 1)
    return {"score": round(support * coverage, 4), "support": round(support, 4), "coverage": round(coverage, 4),
            "unmatched_terms": sorted(qt_all - qt)}


_VOCAB: set[str] | None = None


def _vocab() -> set[str]:
    global _VOCAB
    if _VOCAB is None:
        from .dpr_qdrant import get_index

        _VOCAB = set()
        for p in get_index().passages:
            _VOCAB |= set(tokenize(p["text"] + " " + p["title"]))
    return _VOCAB
