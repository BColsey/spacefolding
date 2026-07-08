#!/usr/bin/env python3
"""
LLMLingua Compression Subprocess

Provides token-level compression via LLMLingua as a JSON-RPC subprocess.
Spacefolding's TypeScript LlmLinguaCompressionProvider spawns this process
and communicates over stdin/stdout.

Usage: python3 scripts/llmlingua-compressor.py [--model <model_id>] [--use-v2 true|false]

JSON-RPC protocol:
  Input:  {"id": 1, "method": "compress", "params": {"context": "...", "rate": 0.5}}
  Output: {"id": 1, "result": {"compressed": "...", "ratio": 0.5, "origin_tokens": 100, "compressed_tokens": 50}}
"""

import sys
import json
import argparse

def parse_bool(value):
    normalized = str(value).strip().lower()
    if normalized in ('1', 'true', 'yes', 'on'):
        return True
    if normalized in ('0', 'false', 'no', 'off'):
        return False
    raise argparse.ArgumentTypeError('--use-v2 must be one of: true, false, 1, 0, yes, no, on, off')

# ponytail: LLMLingua v1 has no canonical 1-3B checkpoint (docs list GPT2-small 125M and Llama-2-7b;
# the 7b OOMs on local 10/11GB GPUs). Qwen2.5-1.5B is a self-sourced ungated ~1.5B causal-LM
# substitution — the "v1-family framing concession" in docs/plans/2026-07-06-whats-next.md.
V2_MODEL = 'microsoft/llmlingua-2-xlm-roberta-large-meetingbank'
V1_MODEL = 'Qwen/Qwen2.5-1.5B'


class _LegacyKVProxy:
    """Compat shim so the v1 perplexity path runs on transformers >=4.44.

    llmlingua 0.2.2 builds past_key_values as a legacy list of (k, v) tuples, but
    modern transformers expects a DynamicCache and calls .get_seq_length() on it
    (else AttributeError: 'list' object has no attribute 'get_seq_length'). Convert
    at the model boundary: list -> DynamicCache on the way in, DynamicCache -> list
    on the way out, so llmlingua keeps seeing lists and the model sees a DynamicCache.
    v1 path only (v2 uses a separate token-classifier path that never touches
    past_key_values). See CLAIMS.md.
    """

    def __init__(self, model):
        self._model = model

    def __call__(self, *args, **kwargs):
        pkv = kwargs.get('past_key_values')
        if isinstance(pkv, list):
            from transformers import DynamicCache
            kwargs['past_key_values'] = DynamicCache.from_legacy_cache(tuple(pkv))
        out = self._model(*args, **kwargs)
        pkv_out = getattr(out, 'past_key_values', None)
        if pkv_out is not None and not isinstance(pkv_out, list) and hasattr(pkv_out, 'to_legacy_cache'):
            try:
                out.past_key_values = pkv_out.to_legacy_cache()
            except Exception:
                pass
        return out

    def __getattr__(self, name):
        return getattr(self._model, name)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--model', default=None)
    parser.add_argument('--use-v2', type=parse_bool, default=True)
    args = parser.parse_args()

    # Family-aware default: an explicit --model always wins; otherwise the v2 path gets the
    # token-classifier and the v1 path gets a causal-LM, so --use-v2 false no longer routes the
    # token-classifier into the perplexity path (which errors).
    model = args.model or (V2_MODEL if args.use_v2 else V1_MODEL)

    # Lazy-load to avoid startup cost
    compressor = None

    def get_compressor():
        nonlocal compressor
        if compressor is None:
            try:
                from llmlingua import PromptCompressor
                compressor = PromptCompressor(model_name=model, use_llmlingua2=args.use_v2)
                if not args.use_v2:
                    compressor.model = _LegacyKVProxy(compressor.model)
            except Exception as e:
                sys.stderr.write(f"Failed to load LLMLingua: {e}\n")
                sys.exit(1)
        return compressor

    sys.stderr.write(f"LLMLingua compressor ready (model={model}, use_llmlingua2={args.use_v2})\n")
    sys.stderr.flush()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            sys.stderr.write(f"Invalid JSON: {line}\n")
            continue

        req_id = req.get('id', 0)
        method = req.get('method', '')

        if method == 'ping':
            print(json.dumps({'id': req_id, 'result': {'status': 'ok'}}))
            sys.stdout.flush()
            continue

        if method == 'compress':
            context = req.get('params', {}).get('context', '')
            rate = req.get('params', {}).get('rate', 0.5)

            try:
                comp = get_compressor()
                result = comp.compress_prompt(
                    context,
                    rate=rate,
                    force_tokens=[],
                )
                print(json.dumps({
                    'id': req_id,
                    'result': {
                        'compressed': result['compressed_prompt'],
                        'ratio': result.get('ratio', 0),
                        'origin_tokens': result.get('origin_tokens', 0),
                        'compressed_tokens': result.get('compressed_tokens', 0),
                    }
                }))
            except Exception as e:
                print(json.dumps({
                    'id': req_id,
                    'error': str(e),
                }))
            sys.stdout.flush()
            continue

        print(json.dumps({'id': req_id, 'error': f'Unknown method: {method}'}))
        sys.stdout.flush()


if __name__ == '__main__':
    main()
