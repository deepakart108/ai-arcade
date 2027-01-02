# AI Arcade

**A free, open-source local AI gaming console for characters, lore, roleplay, interactive fiction and text-based adventures.** Think tabletop roleplaying adventures like Dungeons & Dragons, with your choice of AI game master, original characters, lore and supported optional voices. Create or import compatible JSON/PNG character cards; use interchangeable official, community fine-tuned or abliterated (often called uncensored) Ollama-compatible models. Model behavior, hardware requirements and licenses vary. AI Arcade provides conversational play, not the Dungeons & Dragons rules or assets.

**Deepak Nair created AI Arcade and directed its development from scratch.** It replaced SillyTavern in his own setup. AI Arcade has its own codebase and runs independently of SillyTavern. AI Arcade is an independent implementation built without SillyTavern source code. Compatible character cards can be imported without installing SillyTavern. Deepak defined the features, tested successive builds, requested fixes and adjusted settings himself. Claude Duet implemented features and fixes under his direction. ChatGPT helped prepare the public release.

[Official AI Arcade launch page](https://deepaknair.com/ai-arcade/) · [Download source ZIP](https://github.com/deepakart108/ai-arcade/archive/refs/heads/main.zip) · [Engineering case study: Beyond SillyTavern](https://deepaknair.com/2026/12/31/how-claude-built-ai-arcade/)

## Quick start

**Requirements:** Node.js 24+, npm, and Ollama with a locally installed chat model. Python 3 is only needed for benchmarks. Developed and verified on macOS; text-only use is intended to be portable, but Linux and Windows are not independently tested. Model weights and voice assets are not bundled.

1. Install [Node.js](https://nodejs.org/) and [Ollama](https://ollama.com/). Start Ollama and download a model appropriate for your hardware from the [model library](https://ollama.com/library). For a smaller example: `ollama pull llama3.2:3b`.
2. Clone, install and run:

```sh
git clone https://github.com/deepakart108/ai-arcade.git
cd ai-arcade
npm ci
npm start
```

3. Open http://127.0.0.1:8020/ in your browser. Choose Direct chat, select a locally installed model, and start a conversation. To try a fictional character, choose New character → Import a file and select `examples/archive-guide.json`. Set a default model under Settings if desired.
4. Stop the server with Ctrl+C.

The app creates an ignored `data/` directory with separate SQLite workspace databases, settings and imported cards. On first launch the Everyday library gets three starter adventures (see `starters/`); the Sandbox library starts empty. The user identity is neutral.

On macOS you can instead double-click `Start AI Arcade.command` after installing Node.js and Ollama. Because it is a downloaded script, macOS may block it the first time. If so, open System Settings → Privacy & Security, scroll down and choose **Open Anyway**.

## Make a character

Choose New character. Pick a rating and tap the sample reply you like, then Create character. To have another AI write the character, copy the prompt shown, paste it into that AI, and paste its answer back. Anything you paste into an outside AI is handled under that service's terms.

Ratings are G and PG-13 everywhere. R (adult language and themes, no explicit sex) is offered only in the Sandbox, which is for adults 18 and over. Ratings are instructions to the model, not a content filter: local models can ignore them.

## Use it like an app

With AI Arcade open in Chrome, click **⋮ → Cast, save, and share → Install page as app**. You get a Dock icon and a window with no address bar. The app is only the window: AI Arcade must still be running, so start it with **Start AI Arcade** after you restart your computer.

## Features

- Character picker with archetypes and ratings, or a copyable prompt for an AI of your choice.
- Plain HTML/CSS/vanilla JavaScript interface, streaming text, selectable models.
- Node.js built-in HTTP server and SQLite: 6 base tables and two FTS5 indexes per workspace.
- Scoped memory, window management, summaries and contextual lore.
- JSON/PNG character-card import/export; independent Everyday and Sandbox workspaces; opt-in user context.
- Optional local voice via macOS system speech, Kokoro and whisper.cpp.
- Synthetic fixtures, local-model benchmark scripts, and tests.

## Configuration

| Environment variable | Purpose |
| --- | --- |
| APC_PORT | HTTP port, default 8020. |
| APC_DATA | Local data directory, default data/; use a new directory for testing. |
| APC_DEFAULT_MODEL | Optional exact installed Ollama model tag. |
| OLLAMA_URL | Ollama endpoint, default http://127.0.0.1:11434; remote endpoints receive prompt context. |
| APC_REQUIRE_PASSCODE=1 | Optional local passcode mode; loopback still enforced. |
| APC_ENABLE_KOKORO=1 | Opt into Kokoro; first use downloads model files. |
| APC_MODEL_CACHE | Voice-model cache directory. |
| APC_WHISPER_BIN / APC_WHISPER_MODEL | Optional paths to whisper-cli and a compatible model. |

Default is text-only; the HTTP server is restricted to loopback. Enable Kokoro with `APC_ENABLE_KOKORO=1 npm start` on macOS/Linux shells; PowerShell users can set the environment variable first. The first use downloads model assets; the default does not initiate Kokoro downloads. macOS speech uses installed system voices. For whisper.cpp, install the CLI and obtain a compatible model from its official project before setting the paths. Optional voice providers and OS-specific setup have not been fully retested for this release.

### Card-folder import

If desired, stop the server after first launch and edit `data/config.json` with your own approved absolute path. Default card-folder arrays are empty; no external folder is read automatically.

```json
{
  "libraries": {
    "general": [{"label": "My cards", "dir": "/absolute/path/to/cards"}],
    "sandbox": []
  },
  "allowedHosts": []
}
```

Restart. The import UI copies selected supported cards; it does not need original chat histories. Review unfamiliar imports as untrusted data.

## Architecture

```mermaid
flowchart TD
  B[Browser HTML CSS JavaScript] --> N[Local Node.js HTTP server]
  N --> D[SQLite memory and messages]
  N --> O[Ollama chat API]
  N --> V[Optional local voice providers]
  O --> N
  D --> N
  V --> N
  N --> B
```

See [architecture](docs/ARCHITECTURE.md) and [security](SECURITY.md).

## Tests and benchmark

```sh
npm test
python3 bench/article_benchmark.py gpt-oss:20b
```

The public suite uses synthetic fixtures and isolated temporary data; mock inference is used for integration checks. No model downloads or existing character libraries are needed for the tests. Five scripts cover audio serialization, loopback safeguards, opt-in user context, portable preferences, and synthetic card-import/chat/memory integration. Tests use local ports; stop conflicting listeners. They do not establish production security or full live model/voice compatibility.

The benchmark uses real local inference for an installed tag, runs cold and warm requests, and unloads that model; use only while other inference sessions are idle. See [December 31 measurements](bench/RESULTS.md). The original synthetic long-context benchmark is also in `bench/ollama_bench.py`.

The original benchmark included **Gemma 4 31B Heretic (Q6_K)**, a modified Gemma model intended to reduce unnecessary refusals. It is a candidate for fiction, character dialogue and open-ended ideation, not a guarantee of unrestricted or higher-quality output. Its 11.64 generated tokens/s is not a creative-quality score, and it produced no visible text within either capped request. See [the exact model tag, provenance and creative-work caveats](bench/RESULTS.md#gemma-4-31b-heretic-for-creative-work).

## Provenance and public edition

The original project was developed December 30, 2026. The first three original Git commits credit Claude Opus 5.5 as co-author and the original administrative notes name Claude Duet. Its private history contains 13 commits that day. The case-study counts and timings refer to that original app; the public repository intentionally begins with a clean source snapshot rather than releasing its original history.

Public-release preparation removed hardcoded owner-specific names, model/data-folder defaults, personal card-pack integration and character-specific preset mappings. It contains no private cards, databases, prompts, chat histories, credentials, model weights, or original Git history. Workspaces use generic names, loopback-only defaults are enforced, and Kokoro downloads require opt-in. Additional documentation, fixture, and testing are specific to the public edition.

**Creator, product director and hands-on tester:** Deepak Nair. **Original engineering collaborator:** Claude Duet / Claude Opus 5.5 (documented co-authorship). **Public packaging, neutral defaults and release verification:** ChatGPT.

AI Arcade was developed through repeated real-world use, feedback and refinement: Deepak specified the requirements, used the application, identified problems, requested fixes and adjusted settings himself. Claude Duet contributed engineering work in response to those decisions. The Git evidence establishes documented collaboration, not autonomous AI authorship of the whole product or a record of every manual settings change. The original development conversation and personal configurations are not included in this public release.

## License

MIT for project source, documentation and the example fixture. Third-party dependencies, fonts, models and optional downloaded voices retain their respective licenses. No third-party model weights or voice binaries are redistributed.
