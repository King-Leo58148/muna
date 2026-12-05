#!/usr/bin/env sh
# One-time setup for free AI question generation on the server that hosts Muna.
# Installs Ollama (open source, https://ollama.com) and downloads a small model that runs on CPU.
# Muna detects it automatically; no environment variables are needed.
set -e
MODEL="${1:-qwen2.5:1.5b}"
if ! command -v ollama >/dev/null 2>&1; then
  echo "Installing Ollama..."
  curl -fsSL https://ollama.com/install.sh | sh
fi
# The installer starts Ollama as a service on most Linux servers; start it here if it is not running.
if ! curl -fsS http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  nohup ollama serve >/tmp/ollama.log 2>&1 &
  sleep 3
fi
echo "Downloading model $MODEL (about 1 GB)..."
ollama pull "$MODEL"
echo "Done. Mentors can now use Generate with AI in the question bank."
