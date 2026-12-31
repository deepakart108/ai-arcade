#!/usr/bin/env python3
"""Reproduce the case study's synthetic cold/warm inference workload."""
import argparse
import json
import time
import urllib.request
BASE = "http://127.0.0.1:11434"
PROMPT = "Write a practical, clearly numbered checklist of exactly 12 steps for organizing a fictional neighborhood book exchange. Each step should be one complete sentence. Include no preamble or conclusion."
def post(endpoint, body):
    return urllib.request.urlopen(urllib.request.Request(BASE+endpoint, data=json.dumps(body).encode(), headers={"Content-Type":"application/json"}), timeout=180)
def unload(model):
    with post("/api/generate",{"model":model,"keep_alive":0}) as r: r.read()
def trial(model, n):
    payload={"model":model,"messages":[{"role":"user","content":PROMPT}],"stream":True,"keep_alive":"2m" if n==1 else 0,"options":{"temperature":0,"num_ctx":4096,"num_predict":192,"seed":42}}
    start=time.monotonic(); first=None; visible=None; final={}
    with post("/api/chat",payload) as response:
        for line in response:
            if not line.strip(): continue
            item=json.loads(line); msg=item.get("message",{}); elapsed=time.monotonic()-start
            if first is None and (msg.get("content") or msg.get("thinking")): first=elapsed
            if visible is None and msg.get("content"): visible=elapsed
            if item.get("done"): final=item
    if not final: raise RuntimeError("Ollama returned no final metrics")
    out={k:final.get(k) for k in ("total_duration","load_duration","prompt_eval_count","prompt_eval_duration","eval_count","eval_duration","done_reason")}
    out.update(model=model,trial=n,wall_s=round(time.monotonic()-start,3),first_token_s=round(first,3) if first is not None else None,first_visible_s=round(visible,3) if visible is not None else None,tokens_s=round(final["eval_count"]/(final["eval_duration"]/1e9),2) if final.get("eval_duration") else None)
    return out
if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__); parser.add_argument("models",nargs="+"); args=parser.parse_args()
    for model in args.models:
        unload(model)
        try:
            for n in (1,2): print(json.dumps(trial(model,n)),flush=True)
        finally: unload(model)
