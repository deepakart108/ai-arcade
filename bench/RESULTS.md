# December 31, 2026 raw inference benchmark

Apple M1 Max, 64 GiB unified memory; Ollama 0.40.26. Six direct local requests, no existing character or history, no app/voice overhead. Temperature 0, seed 42, 4096 context, 192 generated-token cap, same fictional book-exchange prompt. Two consecutive trials per model: first no retained model, second immediately warm. OS file cache not cleared. All six requests hit the cap; counts can include internal reasoning. Model size is decimal on-disk GB, not memory use.

| Package | Quantization | Size GB | Cold tok/s | Warm tok/s | Mean tok/s | Cold/warm total seconds |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| gpt-oss:20b | MXFP4 | 13.79 | 60.55 | 60.54 | 60.54 | 5.093 / 3.232 |
| hf.co/TheDrummer/Cydonia-24B-v4.3-GGUF:Q6_K | Q6_K | 19.35 | 16.40 | 16.06 | 16.23 | 20.960 / 12.025 |
| hf.co/Stabhappy/gemma-4-31B-it-heretic-Gguf:Q6_K | Q6_K | 26.01 | 11.63 | 11.65 | 11.64 | 21.977 / 16.748 |

GPT-OSS first visible seconds cold/warm: 3.565 / 1.704; Cydonia: 9.256 / 0.072; Gemma-derived package: no visible answer within the cap. Means computed from unrounded rates. No quality, peak RAM, power or voice latency claims. Tags identify tested packages only, not bundled models or recommendations.

Run `python3 bench/article_benchmark.py MODEL [MODEL ...]` only when other Ollama sessions are idle; the script unloads the chosen models before and after each pair.
