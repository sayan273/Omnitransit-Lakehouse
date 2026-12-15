"""768-D passage/query embeddings + Qdrant vector store (HNSW M=16, ef_construct=200, ef_search=128).

Embeddings:
  * USE_DPR=1 and torch+transformers installed -> facebook/dpr-{ctx,question}-encoder-single-nq-base (768-D)  [live]
  * otherwise -> deterministic signed feature-hashing into 768-D                                           [fallback]

Qdrant:
  * QDRANT_URL (+ QDRANT_API_KEY) set -> Qdrant Cloud / server, real HNSW index
  * otherwise (or unreachable)        -> embedded in-process store (exact scan; HNSW params accepted but unused)
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import re
import time

import numpy as np
from qdrant_client import QdrantClient, models

from ..config import settings

STOP = set(
    "a an and are as at be by can do does long allowed required allow need many much check for from how i if in into is it its may must not of on or per shall should so than that the their then there these this to under was what when where which who whom why will with within you your has have had been being any each other such".split()
)


def stem(t: str) -> str:
    """Crude suffix stripper so drive/driver/driving and placard/placards collapse together."""
    if len(t) > 3 and t.endswith("s") and not t.endswith("ss"):
        t = t[:-1]
    for suf in ("ing", "ers", "er", "ed"):
        if len(t) > len(suf) + 3 and t.endswith(suf):
            t = t[: -len(suf)]
            break
    if len(t) > 4 and t.endswith("e"):
        t = t[:-1]
    return t


def tokenize(text: str) -> list[str]:
    toks = re.findall(r"[a-z0-9][a-z0-9\.\-]*", text.lower())
    out = []
    for t in toks:
        t = t.strip(".-")
        if len(t) < 2 or t in STOP:
            continue
        out.append(stem(t))
    return out


class Embedder:
    dim = settings.embed_dim

    def __init__(self):
        self.source = "fallback"
        self.model_name = "feature-hashing-768"
        self._ctx = self._q = self._tok_c = self._tok_q = None
        if settings.use_dpr and importlib.util.find_spec("transformers") and importlib.util.find_spec("torch"):
            try:
                from transformers import AutoTokenizer, DPRContextEncoder, DPRQuestionEncoder

                c, q = "facebook/dpr-ctx_encoder-single-nq-base", "facebook/dpr-question_encoder-single-nq-base"
                # AutoTokenizer follows each checkpoint's own tokenizer_config (the ctx checkpoint declares the question tokenizer class)
                self._tok_c, self._ctx = AutoTokenizer.from_pretrained(c), DPRContextEncoder.from_pretrained(c).eval()
                self._tok_q, self._q = AutoTokenizer.from_pretrained(q), DPRQuestionEncoder.from_pretrained(q).eval()
                self.source, self.model_name = "live", "dpr-single-nq-base"
            except Exception:
                self.source = "fallback"

    @staticmethod
    def _hash_vec(text: str, dim: int) -> np.ndarray:
        v = np.zeros(dim, dtype=np.float32)
        toks = tokenize(text)
        grams = [(t, 1.0) for t in toks] + [(f"{a}_{b}", 0.5) for a, b in zip(toks, toks[1:])]
        for g, w in grams:
            h = int.from_bytes(hashlib.md5(g.encode()).digest()[:8], "little")
            v[h % dim] += w * (1.0 if (h >> 40) & 1 else -1.0)
        n = np.linalg.norm(v)
        return v / n if n else v

    def _dpr(self, texts, tok, model):
        import torch

        with torch.no_grad():
            enc = tok(texts, padding=True, truncation=True, max_length=256, return_tensors="pt")
            e = model(**enc).pooler_output.numpy().astype(np.float32)
        return e / np.linalg.norm(e, axis=1, keepdims=True)

    def embed_passages(self, texts: list[str]) -> np.ndarray:
        if self._ctx is not None:
            return self._dpr(texts, self._tok_c, self._ctx)
        return np.stack([self._hash_vec(t, self.dim) for t in texts])

    def embed_query(self, text: str) -> np.ndarray:
        if self._q is not None:
            return self._dpr([text], self._tok_q, self._q)[0]
        return self._hash_vec(text, self.dim)


class SopIndex:
    def __init__(self):
        self.embedder = Embedder()
        self.note: str | None = None
        self.client, self.mode = self._connect()
        self.passages: list[dict] = []
        self._matrix: np.ndarray | None = None
        self.seed()

    def _connect(self) -> tuple[QdrantClient, str]:
        """Qdrant Cloud / server when QDRANT_URL is set (and reachable); embedded in-process store otherwise."""
        if settings.qdrant_url:
            try:
                c = QdrantClient(url=settings.qdrant_url, api_key=settings.qdrant_api_key or None, timeout=30)
                c.get_collections()  # fail fast on bad URL / API key
                return c, "server-hnsw"
            except Exception as e:  # noqa: BLE001
                self.note = f"QDRANT_URL set but unreachable ({type(e).__name__}); using embedded exact-scan store"
        return QdrantClient(location=":memory:"), "embedded-local"

    def seed(self) -> None:
        self.passages = json.loads(settings.seed_sops.read_text(encoding="utf-8"))
        vecs = self.embedder.embed_passages([f"{p['title']}. {p['text']}" for p in self.passages])
        self._matrix = vecs
        name = settings.qdrant_collection
        if self.client.collection_exists(name):
            self.client.delete_collection(name)
        self.client.create_collection(
            name,
            vectors_config=models.VectorParams(size=settings.embed_dim, distance=models.Distance.COSINE),
            hnsw_config=models.HnswConfigDiff(m=settings.hnsw_m, ef_construct=settings.hnsw_ef_construct),
        )
        if self.mode == "server-hnsw":  # Qdrant Cloud can reject filters on unindexed payload fields
            self.client.create_payload_index(name, field_name="domain", field_schema=models.PayloadSchemaType.KEYWORD)
        self.client.upsert(
            name,
            points=[models.PointStruct(id=i, vector=vecs[i].tolist(), payload=p) for i, p in enumerate(self.passages)],
            wait=True,
        )

    def search(self, query: str, top_k: int = 5, domain: str | None = None) -> list[dict]:
        qv = self.embedder.embed_query(query)
        flt = (
            models.Filter(must=[models.FieldCondition(key="domain", match=models.MatchValue(value=domain))])
            if domain
            else None
        )
        res = self.client.query_points(
            settings.qdrant_collection,
            query=qv.tolist(),
            limit=top_k,
            query_filter=flt,
            search_params=models.SearchParams(hnsw_ef=settings.hnsw_ef_search) if self.mode == "server-hnsw" else None,
            with_payload=True,
        ).points
        return [{**r.payload, "score": float(r.score)} for r in res]

    def probe_latency_ms(self, query: str = "hazmat placard requirements") -> float:
        t0 = time.perf_counter()
        self.search(query, 5)
        return (time.perf_counter() - t0) * 1000

    def recall_at_k(self, k: int = 10, n_queries: int = 16) -> float | None:
        """Live recall@k of Qdrant results vs exact brute force (only meaningful with a server HNSW index)."""
        if self.mode != "server-hnsw" or self._matrix is None:
            return None
        rng = np.random.default_rng(0)
        hit = tot = 0
        for _ in range(n_queries):
            q = self._matrix[rng.integers(len(self._matrix))] + rng.normal(0, 0.05, self.embedder.dim).astype(np.float32)
            q /= np.linalg.norm(q)
            exact = set(np.argsort(-(self._matrix @ q))[:k].tolist())
            got = {
                r.id
                for r in self.client.query_points(
                    settings.qdrant_collection, query=q.tolist(), limit=k,
                    search_params=models.SearchParams(hnsw_ef=settings.hnsw_ef_search),
                ).points
            }
            hit += len(exact & got)
            tot += k
        return round(hit / tot, 4)


_index: SopIndex | None = None


def get_index() -> SopIndex:
    global _index
    if _index is None:
        _index = SopIndex()
    return _index
