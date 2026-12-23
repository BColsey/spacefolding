"""Offline token counts for evaluator-owned reference edits. No generation."""
from contextlib import closing
from hashlib import file_digest, sha256
import json
from pathlib import Path
import sys

from infer import MODEL, OUTPUT, RUNTIME, frame, llama_cpp


def main():
    path = Path(sys.argv[1])
    with path.open("rb") as stream:
        if file_digest(stream, "sha256").hexdigest() != MODEL or llama_cpp.__version__ != RUNTIME:
            raise ValueError("unexpected tokenizer or checkpoint")
    data = json.load(sys.stdin)
    with closing(llama_cpp.Llama(model_path=str(path), vocab_only=True, n_gpu_layers=0, verbose=False)) as model:
        # Check the vocabulary-only path against every original input before counting any edits.
        for request, row in zip(data["requests"], data["counts"], strict=True):
            prompt = frame(request)
            tokens = model.tokenize(prompt, add_bos=False, special=True)
            if sha256(prompt).hexdigest() != row["prompt"] or len(tokens) != row["input"]:
                raise ValueError("prompt fingerprint or token count changed")
        counts = [
            None if wire is None else len(model.tokenize(wire.encode("utf-8"), add_bos=False, special=False))
            for wire in data["edits"]
        ]
    print(json.dumps({"model": MODEL, "runtime": RUNTIME, "limit": OUTPUT, "tokens": counts}))


if __name__ == "__main__":
    main()
