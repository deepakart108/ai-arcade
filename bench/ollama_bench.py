#!/usr/bin/env python3
"""Measure raw Ollama latency with non-sensitive prompts.

Usage: python3 ollama_bench.py MODEL [--ctx 8192] [--fill 6000] [--max 200] [--cold]
Prints JSON with load time, prompt-eval speed, time to first token, tokens/s.
"""
import json, sys, time, urllib.request, argparse

OLLAMA = "http://127.0.0.1:11434"

FILLER = ("The lighthouse keeper wrote in the log each evening about the weather, "
          "the ships that passed, the gulls on the rocks and the colour of the sea. ")


def post(path, body, stream=False):
    req = urllib.request.Request(OLLAMA + path, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    return urllib.request.urlopen(req, timeout=600)


def unload(model):
    try:
        post("/api/generate", {"model": model, "keep_alive": 0}).read()
    except Exception:
        pass


def run(model, ctx, fill_tokens, max_tokens, think=False):
    history = []
    # Build a long history of roughly fill_tokens tokens (~4 chars per token).
    approx = 0
    i = 0
    while approx < fill_tokens:
        u = f"Tell me about day {i} at the lighthouse. " + FILLER * 3
        a = FILLER * 4
        history += [{"role": "user", "content": u}, {"role": "assistant", "content": a}]
        approx += (len(u) + len(a)) // 4
        i += 1
    msgs = [{"role": "system", "content": "You are a friendly storyteller. Answer in two or three sentences."}]
    msgs += history
    msgs.append({"role": "user", "content": "Describe a calm morning at the lighthouse."})
    body = {"model": model, "messages": msgs, "stream": True, "think": think,
            "options": {"num_ctx": ctx, "num_predict": max_tokens, "temperature": 0.7}}
    t0 = time.time()
    first = None
    final = {}
    chars = 0
    with post("/api/chat", body) as r:
        for line in r:
            if not line.strip():
                continue
            d = json.loads(line)
            c = d.get("message", {}).get("content", "")
            if c and first is None:
                first = time.time()
            chars += len(c)
            if d.get("done"):
                final = d
    t1 = time.time()
    ns = 1e9
    return {
        "model": model, "num_ctx": ctx, "history_tokens_target": fill_tokens,
        "prompt_tokens": final.get("prompt_eval_count"),
        "load_s": round(final.get("load_duration", 0) / ns, 2),
        "prompt_eval_s": round(final.get("prompt_eval_duration", 0) / ns, 2),
        "prompt_tok_per_s": round(final.get("prompt_eval_count", 0) / max(final.get("prompt_eval_duration", 1) / ns, 1e-9), 1),
        "gen_tokens": final.get("eval_count"),
        "gen_tok_per_s": round(final.get("eval_count", 0) / max(final.get("eval_duration", 1) / ns, 1e-9), 1),
        "ttft_s": round((first or t1) - t0, 2),
        "total_s": round(t1 - t0, 2),
        "done_reason": final.get("done_reason"),
    }


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("model")
    ap.add_argument("--ctx", type=int, default=8192)
    ap.add_argument("--fill", type=int, default=6000)
    ap.add_argument("--max", type=int, default=200)
    ap.add_argument("--cold", action="store_true")
    ap.add_argument("--repeat", type=int, default=1)
    a = ap.parse_args()
    if a.cold:
        unload(a.model)
        time.sleep(2)
    for n in range(a.repeat):
        res = run(a.model, a.ctx, a.fill, a.max)
        res["run"] = n + 1
        print(json.dumps(res), flush=True)
