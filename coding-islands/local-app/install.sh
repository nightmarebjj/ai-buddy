#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$HOME/.local/share/coding-islands"
SERVICE_DIR="$HOME/.config/systemd/user"
APP_FILE="$SERVICE_DIR/coding-islands.service"
DESKTOP_DIR="$HOME/.local/share/applications"

RAW="https://raw.githubusercontent.com/nightmarebjj/ai-buddy/main/coding-islands"

if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 is required. On Ubuntu it is usually already installed."
  exit 1
fi
if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required. Install it once with: sudo apt install curl"
  exit 1
fi
if ! command -v systemctl >/dev/null 2>&1; then
  echo "systemd is required for automatic start."
  exit 1
fi

mkdir -p "$APP_DIR" "$SERVICE_DIR" "$DESKTOP_DIR"

echo "Installing Coding Islands local app..."
curl -fsSL "$RAW/index.html" -o "$APP_DIR/index.html"
curl -fsSL "$RAW/local-app/server.py" -o "$APP_DIR/server.py"
chmod 700 "$APP_DIR"
chmod 600 "$APP_DIR/index.html" "$APP_DIR/server.py"

PYTHON="$(command -v python3)"
cat > "$APP_FILE" <<EOF
[Unit]
Description=Coding Islands local AI app

[Service]
Type=simple
WorkingDirectory=$APP_DIR
ExecStart=$PYTHON $APP_DIR/server.py
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=$APP_DIR

[Install]
WantedBy=default.target
EOF

cat > "$DESKTOP_DIR/coding-islands.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=Coding Islands
Comment=Open Coding Islands with local AI
Exec=xdg-open http://127.0.0.1:8765/
Icon=applications-games
Terminal=false
Categories=Education;Game;
EOF
chmod 644 "$APP_FILE" "$DESKTOP_DIR/coding-islands.desktop"

systemctl --user daemon-reload
systemctl --user enable coding-islands.service
if systemctl --user is-active --quiet coding-islands.service; then
  systemctl --user restart coding-islands.service
else
  systemctl --user start coding-islands.service
fi

echo
echo "Coding Islands is installed and will start automatically when you log in."
echo "Opening http://127.0.0.1:8765/"
if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "http://127.0.0.1:8765/" >/dev/null 2>&1 || true
fi
echo "You can also open Coding Islands from the Ubuntu applications menu."
echo "Liyana will not need the Terminal."
