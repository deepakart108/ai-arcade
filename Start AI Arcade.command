#!/bin/bash
# Double-click to start AI Arcade. Keep this file inside the ai-arcade folder.
cd "$(dirname "$0")" || exit 1
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
PORT="${APC_PORT:-8020}"
OLLAMA="${OLLAMA_URL:-http://127.0.0.1:11434}"
URL="http://127.0.0.1:$PORT/"
STARTER_MODEL="llama3.2:3b"

say_step() { printf '\n==> %s\n' "$1"; }
stop() { printf '\n%s\n' "$1"; [ -n "$2" ] && open "$2" 2>/dev/null; read -r -p "Press Return to close." _; exit 1; }
arcade_up() { curl -fsS --max-time 2 "$URL" 2>/dev/null | grep -q "<title>AI Arcade"; }
ollama_up() { curl -fsS --max-time 2 "$OLLAMA/api/tags" >/dev/null 2>&1; }

[ -f package.json ] && [ -f server/index.js ] || stop "Move this file into the ai-arcade folder, then open it again."

if arcade_up; then say_step "AI Arcade is already running."; open "$URL"; exit 0; fi

say_step "Checking Node.js"
command -v node >/dev/null && command -v npm >/dev/null || stop "Install Node.js 24 or newer, then open this again." "https://nodejs.org/"
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 24 ] || stop "Your Node.js is $(node -v). AI Arcade needs 24 or newer." "https://nodejs.org/"

say_step "Checking Ollama"
if ! ollama_up; then
  open -a Ollama 2>/dev/null
  for _ in $(seq 1 30); do ollama_up && break; sleep 1; done
fi
ollama_up || stop "Ollama isn't answering. Install it or start it, then open this again." "https://ollama.com/download"

if curl -fsS "$OLLAMA/api/tags" | grep -Eq '"models":[[:space:]]*\[\]'; then
  say_step "No chat model is installed yet."
  command -v ollama >/dev/null || stop "Download a model in Ollama, then open this again."
  read -r -p "Download the starter model $STARTER_MODEL (about 2 GB)? [y/N] " yes
  [[ "$yes" =~ ^[Yy] ]] || stop "AI Arcade needs a model before it can chat."
  ollama pull "$STARTER_MODEL" || stop "The model download failed. Check your connection and try again."
fi

if [ ! -d node_modules ]; then
  say_step "First run: installing app files (needs internet)"
  npm ci || stop "Installation failed. The messages above say why."
fi

say_step "Starting AI Arcade. Keep this window open. Close it to stop."
node server/index.js &
SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT INT TERM HUP
for _ in $(seq 1 30); do
  arcade_up && break
  kill -0 $SERVER 2>/dev/null || stop "AI Arcade stopped while starting. Port $PORT may be in use."
  sleep 1
done
arcade_up && open "$URL"
wait $SERVER
