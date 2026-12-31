# Architecture

- Browser: public/index.html, style.css, app.js, audio.js, mic.js and generic character-profile utilities.
- HTTP server: server/index.js routes local requests and streams output. Auth implements optional local passcodes and separate workspaces.
- server/db.js: two distinct workspace database files. Each has six base tables (characters, chats, messages, memories, lore, settings), two FTS5 virtual tables, synchronization triggers, write-ahead logging and foreign keys.
- server/context.js assembles character and opt-in user context, recent chat, rolling summary, keyword-retrieved memory and lore; server/memory.js schedules summaries.
- server/cards.js normalizes portable JSON/PNG character cards.
- server/providers/ollama.js handles installed models and the streamed chat API. Optional macOS/Kokoro speech and whisper.cpp transcription are separate adapters.

Model selection and voice are independently configurable. The repository starts with no user-specific card directories. A separate data directory is required for each instance and never belongs in Git. Moving inference to a remote endpoint alters the privacy boundary.
