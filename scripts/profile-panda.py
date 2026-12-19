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
cases = json.load(sys.stdin)
elapsed = []
hits = 0
for i, case in enumerate(cases * 6):
    start = time.perf_counter()
    seq = tokenizer.encode(f"[ctx] langs=typescript files_in_scope={case['files']}\n[task] {case['text']}")
    logits = session.run(["category"], {"input_ids": np.array([seq.ids], dtype=np.int64),
                                      "attention_mask": np.array([seq.attention_mask], dtype=np.int64)})[0]
    label = heads["label_order"]["categories"][int(logits.argmax())]
    if i < len(cases):
        hits += int(label == case["category"])
    else:
        elapsed.append(1000 * (time.perf_counter() - start))
print(json.dumps(dict(categoryMatches=hits, samples=len(elapsed), medianMs=np.median(elapsed),
                      p95Ms=np.percentile(elapsed, 95))))
