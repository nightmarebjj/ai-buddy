# Coding Islands Local App

This companion app makes Coding Islands and Ollama same-origin in the browser.

## Install on Ubuntu

Run this once in Terminal as the parent account:

```bash
curl -fsSL https://raw.githubusercontent.com/nightmarebjj/ai-buddy/main/coding-islands/local-app/install.sh -o ~/install-coding-islands.sh && bash ~/install-coding-islands.sh
```

The installer downloads the current Coding Islands page and local proxy, installs a user-level systemd service, and creates an Ubuntu app-menu shortcut. It does not require sudo.

The service binds only to 127.0.0.1:8765 and forwards /api/chat to Ollama on 127.0.0.1:11434. It does not expose either service to the local network or Internet.

When online, the local helper automatically checks the trusted GitHub project for the newest game page at startup and when you reopen or refresh the page (at most once a minute). It keeps the last good local page if GitHub is unavailable, so the app still opens offline.

Open http://127.0.0.1:8765/ or launch Coding Islands from the Ubuntu applications menu. The helper starts automatically at login. Liyana does not need the Terminal.

## Uninstall

```bash
systemctl --user disable --now coding-islands.service
rm -f ~/.config/systemd/user/coding-islands.service ~/.local/share/applications/coding-islands.desktop
rm -rf ~/.local/share/coding-islands
systemctl --user daemon-reload
```
