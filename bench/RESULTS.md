# December 31, 2026 raw inference benchmark

Apple M1 Max, 64 GiB unified memory; Ollama 0.40.26. Six direct local requests, no existing character or history, no app/voice overhead. Temperature 0, seed 42, 4096 context, 192 generated-token cap, same fictional book-exchange prompt. Two consecutive trials per model: first no retained model, second immediately warm. OS file cache not cleared. All six requests hit the cap; counts can include internal reasoning. Model size is decimal on-disk GB, not memory use.

| Model and exact installed Ollama tag | Quantization | Size GB | Cold tok/s | Warm tok/s | Mean tok/s | Cold/warm total seconds |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| gpt-oss:20b | MXFP4 | 13.79 | 60.55 | 60.54 | 60.54 | 5.093 / 3.232 |
| hf.co/TheDrummer/Cydonia-24B-v4.3-GGUF:Q6_K | Q6_K | 19.35 | 16.40 | 16.06 | 16.23 | 20.960 / 12.025 |
| **Gemma 4 31B Heretic** (30.7B parameters): `hf.co/Stabhappy/gemma-4-31B-it-heretic-Gguf:Q6_K` | Q6_K | 26.01 | 11.63 | 11.65 | 11.64 | 21.977 / 16.748 |

GPT-OSS first visible seconds cold/warm: 3.565 / 1.704; Cydonia: 9.256 / 0.072; Gemma 4 31B Heretic: no visible answer within the cap. Means computed from unrounded rates. No quality, peak RAM, power or voice latency claims. Tags identify tested packages only, not bundled models or recommendations.

## Gemma 4 31B Heretic for creative work

Ollama identifies this installed package as Gemma 4, 30.7B parameters, GGUF Q6_K; the publisher lists the [upstream Heretic modification](https://huggingface.co/coder3101/gemma-4-31B-it-heretic) of Google's instruction-tuned Gemma 4 31B. The [GGUF package](https://huggingface.co/Stabhappy/gemma-4-31B-it-heretic-Gguf) is distinct from Dolphin. Heretic is a model-modification project designed to reduce refusal behavior without conventional retraining ([project documentation](https://github.com/p-e-w/heretic)). For legitimate creative tasks, fewer unnecessary refusals can make it easier to explore speculative fiction, complex characters, unconventional dialogue, dramatic conflict and different narrative voices. The app's separate character configuration, model selector and local memory let creators experiment with a different model without replacing the entire interface.

Reduced refusal behavior does not guarantee unrestricted responses, stronger writing, factual accuracy or safe output. The measured 11.64 generated tokens/s does not measure creative quality; neither capped trial produced visible answer text. Longer response budgets and separate creative-quality evaluations are necessary to judge suitability. Nothing in this comparison requires access to private conversations.

Run `python3 bench/article_benchmark.py MODEL [MODEL ...]` only when other Ollama sessions are idle; the script unloads the chosen models before and after each pair.
