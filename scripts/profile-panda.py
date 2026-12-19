"""Optional offline comparison. Only accept the pinned upstream data files."""
import hashlib
import json
from pathlib import Path
import sys
import time

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


def artifact(name, expected):
    data = (Path(sys.argv[1]) / name).read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError("Unexpected profiler artifact")
    return data


heads = json.loads(artifact("heads.json", "1d9c385647d56e94b1628b85d96ee77035d8a1914e2694b049171c56c1e8d58b"))
tokenizer = Tokenizer.from_str(artifact("tokenizer.json", "ca870c678352403d107496dc78899fa666ed0f56fef63e88ae398fafe5d78c45").decode())
model = artifact("model.int8.onnx", "b52d463905808efd892c91917e3010985359e259fe7a514ae083967c98fa2216")
options = ort.SessionOptions()
options.intra_op_num_threads = 2
session = ort.InferenceSession(model, options, providers=["CPUExecutionProvider"])
tokenizer.enable_truncation(max_length=heads["max_len"])
profiles = []
for case in json.load(sys.stdin):
    start = time.perf_counter()
    seq = tokenizer.encode(f"[ctx] files_in_scope={case['files']}\n[task] {case['text'].strip()}")
    category, ordinal = session.run(
        ["category", "difficulty"],
        {"input_ids": np.array([seq.ids], dtype=np.int64),
         "attention_mask": np.array([seq.attention_mask], dtype=np.int64)},
    )
    label = heads["label_order"]["categories"][int(category.argmax())]
    # Expected ordinal level = 1 + sum of the nine conditional survival products.
    logits = ordinal[0].astype(np.float64) / heads["temperatures"]["difficulty"]
    difficulty = 1 + np.cumprod(1 / (1 + np.exp(-logits))).sum()
    profiles.append(dict(category=label, difficulty=round(float(difficulty), 2),
                         ms=round(1000 * (time.perf_counter() - start), 3)))
print(json.dumps(profiles, allow_nan=False))
