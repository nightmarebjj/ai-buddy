#!/usr/bin/env python3
"""Local-only Coding Islands web app and Ollama proxy.

The browser connects only to this same-origin server on 127.0.0.1.
This process forwards AI requests to Ollama over the loopback interface.
It never exposes Ollama on the LAN or the public Internet.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
import json
import os
import threading
import time

HOST = "127.0.0.1"
PORT = 8765
OLLAMA_BASE = "http://127.0.0.1:11434"
APP_DIR = Path(__file__).resolve().parent
INDEX_FILE = APP_DIR / "index.html"
MAX_BODY = 24_000
INDEX_UPDATE_URL = "https://raw.githubusercontent.com/nightmarebjj/ai-buddy/main/coding-islands/index.html"
_INDEX_UPDATE_LOCK = threading.Lock()
_LAST_INDEX_UPDATE_CHECK = 0.0


def refresh_index_from_github():
    """Refresh the local UI from the trusted repo, keeping the cached copy offline-safe."""
    global _LAST_INDEX_UPDATE_CHECK
    now = time.monotonic()
    if now - _LAST_INDEX_UPDATE_CHECK < 60:
        return
    with _INDEX_UPDATE_LOCK:
        now = time.monotonic()
        if now - _LAST_INDEX_UPDATE_CHECK < 60:
            return
        _LAST_INDEX_UPDATE_CHECK = now
        try:
            request = Request(
                INDEX_UPDATE_URL,
                headers={"User-Agent": "Coding-Islands-Local"}
            )
            with urlopen(request, timeout=3) as response:
                data = response.read(2_000_001)
            if len(data) > 2_000_000 or not data.lstrip().lower().startswith(b"<!doctype html"):
                return
            try:
                if INDEX_FILE.read_bytes() == data:
                    return
            except OSError:
                pass
            temporary_file = INDEX_FILE.with_name(INDEX_FILE.name + ".tmp")
            temporary_file.write_bytes(data)
            temporary_file.replace(INDEX_FILE)
        except Exception:
            # Keep serving the last known-good local copy when offline or GitHub is unavailable.
            return


class Handler(BaseHTTPRequestHandler):
    server_version = "CodingIslandsLocal/1.0"

    def send_bytes(self, status, content_type, data):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        self.wfile.write(data)

    def send_json(self, status, value):
        data = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_bytes(status, "application/json; charset=utf-8", data)

    def do_GET(self):
        if self.path in ("/", "/index.html"):
            threading.Thread(target=refresh_index_from_github, daemon=True).start()
            try:
                data = INDEX_FILE.read_bytes()
            except OSError:
                return self.send_json(500, {"error": "Coding Islands local files are missing. Run the installer again."})
            return self.send_bytes(200, "text/html; charset=utf-8", data)

        if self.path == "/health":
            try:
                with urlopen(OLLAMA_BASE + "/api/tags", timeout=4) as response:
                    payload = json.loads(response.read().decode("utf-8"))
                models = [m.get("name", "") for m in payload.get("models", [])]
                model_ready = any(name.startswith("qwen3:4b-instruct") for name in models)
                return self.send_json(200, {
                    "ok": True,
                    "ollama": True,
                    "model": "qwen3:4b-instruct",
                    "modelInstalled": model_ready
                })
            except Exception:
                return self.send_json(503, {"ok": False, "ollama": False, "error": "Ollama is not running yet."})

        if self.path == "/api/tags":
            return self.proxy_get("/api/tags")

        if self.path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
            return

        return self.send_json(404, {"error": "Not found"})

    def proxy_get(self, path):
        try:
            req = Request(OLLAMA_BASE + path, method="GET")
            with urlopen(req, timeout=10) as response:
                data = response.read()
                self.send_bytes(response.status, response.headers.get_content_type(), data)
        except HTTPError as error:
            self.send_bytes(error.code, "application/json; charset=utf-8", error.read())
        except (URLError, TimeoutError, OSError):
            self.send_json(503, {"error": "Ollama is not responding. Check that it is running."})

    def do_POST(self):
        if self.path != "/api/chat":
            return self.send_json(404, {"error": "Not found"})

        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self.send_json(400, {"error": "Invalid request size"})

        if size < 1 or size > MAX_BODY:
            return self.send_json(413, {"error": "The request is too large or empty."})

        body = self.rfile.read(size)
        try:
            parsed = json.loads(body.decode("utf-8"))
            if parsed.get("model") != "qwen3:4b-instruct":
                return self.send_json(400, {"error": "Only the installed local Coding Islands model is enabled."})
            if parsed.get("stream", False) is not False:
                return self.send_json(400, {"error": "Streaming is not enabled for this builder."})
            # Force Qwen3's non-thinking response mode. The /no_think directive
            # also supports older Ollama builds that ignore the top-level flag.
            parsed["think"] = False
            parsed.setdefault("options", {})["num_predict"] = max(
                1000, int(parsed.get("options", {}).get("num_predict", 0) or 0)
            )
            messages = parsed.get("messages", [])
            if messages and messages[-1].get("role") == "user":
                content = messages[-1].get("content", "")
                if "/no_think" not in content:
                    messages[-1]["content"] = content + "\n/no_think"
            body = json.dumps(parsed, ensure_ascii=False).encode("utf-8")
        except (UnicodeDecodeError, json.JSONDecodeError, AttributeError):
            return self.send_json(400, {"error": "Invalid JSON request."})

        try:
            req = Request(
                OLLAMA_BASE + "/api/chat",
                data=body,
                headers={"Content-Type": "application/json", "Accept": "application/json"},
                method="POST"
            )
            with urlopen(req, timeout=180) as response:
                data = response.read()
                self.send_bytes(response.status, "application/json; charset=utf-8", data)
        except HTTPError as error:
            self.send_bytes(error.code, "application/json; charset=utf-8", error.read())
        except TimeoutError:
            self.send_json(504, {"error": "The local AI took too long. Try a shorter idea."})
        except (URLError, OSError):
            self.send_json(503, {"error": "Ollama is not responding. Make sure the Ollama service is running."})

    def log_message(self, fmt, *args):
        # Do not log request content or any user prompts.
        print("%s - %s" % (self.address_string(), fmt % args), flush=True)


def main():
    threading.Thread(target=refresh_index_from_github, daemon=True).start()
    if not INDEX_FILE.is_file():
        raise SystemExit("Missing index.html. Run the Coding Islands installer again.")
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    print("Coding Islands is available at http://127.0.0.1:%d/" % PORT, flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
