# Security and privacy

AI Arcade is a personal local-first application, not audited production software. The public edition refuses non-loopback binding. Do not expose it through tunnels, proxies, port forwarding, or a public host. Optional local passcodes do not encrypt SQLite files.

Ollama defaults to a loopback address. Changing OLLAMA_URL may send conversation context to an external endpoint. Optional Kokoro setup may download model assets. Configured whisper.cpp processes recordings locally. Imported character files and model replies are untrusted text; review them and avoid sensitive inputs.

The configured data directory contains settings, conversations, imported assets and backups. Protect it with operating-system access controls and encryption. Never commit private databases, logs, tokens or credentials. If reporting a suspected vulnerability, do not include private chats, credentials or identifiable information in public issues. Use GitHub private vulnerability reporting if available; otherwise contact via https://deepaknair.com/ with a fictional minimal reproduction. MIT software is supplied without warranty.
