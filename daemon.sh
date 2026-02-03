#!/usr/bin/env bash
set -euo pipefail

# --- Constants ---
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$SCRIPT_DIR"
LOGS_DIR="$PROJECT_ROOT/logs"

# macOS
LAUNCHD_LABEL="com.telaude.bot"
LAUNCHD_PLIST="$HOME/Library/LaunchAgents/${LAUNCHD_LABEL}.plist"

# Linux
SYSTEMD_NAME="telaude"
SYSTEMD_UNIT="$HOME/.config/systemd/user/${SYSTEMD_NAME}.service"

# --- Colors ---
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BOLD='\033[1m'
NC='\033[0m'

ok()   { echo -e "  ${GREEN}✔${NC} $1"; }
err()  { echo -e "  ${RED}✘${NC} $1" >&2; }
warn() { echo -e "  ${YELLOW}!${NC} $1"; }

# --- OS Detection ---
detect_os() {
  case "$(uname -s)" in
    Darwin*) echo "macos" ;;
    Linux*)  echo "linux" ;;
    *)       echo "unknown" ;;
  esac
}

# --- Path Detection ---
detect_node_bin_dir() {
  local node_path
  node_path="$(which node 2>/dev/null)" || { err "node not found in PATH"; exit 1; }
  dirname "$node_path"
}

# --- Service File Generators ---
generate_launchd_plist() {
  local node_bin_dir="$1"
  mkdir -p "$HOME/Library/LaunchAgents"
  mkdir -p "$LOGS_DIR"
  cat > "$LAUNCHD_PLIST" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${LAUNCHD_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>/bin/bash</string>
        <string>${PROJECT_ROOT}/run.sh</string>
    </array>
    <key>WorkingDirectory</key>
    <string>${PROJECT_ROOT}</string>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>${node_bin_dir}:/usr/local/bin:/usr/bin:/bin</string>
        <key>NODE_ENV</key>
        <string>production</string>
    </dict>
    <key>StandardOutPath</key>
    <string>${LOGS_DIR}/telaude.log</string>
    <key>StandardErrorPath</key>
    <string>${LOGS_DIR}/telaude.error.log</string>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <false/>
</dict>
</plist>
EOF
}

generate_systemd_unit() {
  local node_bin_dir="$1"
  mkdir -p "$(dirname "$SYSTEMD_UNIT")"
  mkdir -p "$LOGS_DIR"
  cat > "$SYSTEMD_UNIT" << EOF
[Unit]
Description=Telaude Telegram Bot
After=network.target

[Service]
Type=simple
WorkingDirectory=${PROJECT_ROOT}
ExecStart=/bin/bash ${PROJECT_ROOT}/run.sh
Restart=no
Environment="PATH=${node_bin_dir}:/usr/local/bin:/usr/bin:/bin"
Environment="NODE_ENV=production"
StandardOutput=append:${LOGS_DIR}/telaude.log
StandardError=append:${LOGS_DIR}/telaude.error.log

[Install]
WantedBy=default.target
EOF
}

# --- Commands ---
cmd_install() {
  local os="$(detect_os)"
  [[ "$os" == "unknown" ]] && { err "Unsupported OS"; exit 1; }

  echo -e "${BOLD}Installing telaude daemon ($os)...${NC}"
  echo ""

  # Check requirements
  command -v node &>/dev/null || { err "node not found"; exit 1; }
  command -v pnpm &>/dev/null || { err "pnpm not found"; exit 1; }
  [[ -x "$PROJECT_ROOT/run.sh" ]] || { err "run.sh not found or not executable"; exit 1; }
  ok "Requirements OK"

  local node_bin_dir
  node_bin_dir="$(detect_node_bin_dir)"
  ok "node bin: $node_bin_dir"

  # Build
  echo ""
  echo -e "${BOLD}Building...${NC}"
  (cd "$PROJECT_ROOT" && pnpm install --silent && pnpm build --silent)
  ok "Build complete"

  # Generate service
  echo ""
  if [[ "$os" == "macos" ]]; then
    # Unload first if already loaded
    launchctl bootout "gui/$(id -u)/$LAUNCHD_LABEL" 2>/dev/null || true
    generate_launchd_plist "$node_bin_dir"
    ok "Generated $LAUNCHD_PLIST"
    launchctl bootstrap "gui/$(id -u)" "$LAUNCHD_PLIST"
    ok "Service registered (starts on login)"
  elif [[ "$os" == "linux" ]]; then
    systemctl --user stop "$SYSTEMD_NAME" 2>/dev/null || true
    generate_systemd_unit "$node_bin_dir"
    ok "Generated $SYSTEMD_UNIT"
    systemctl --user daemon-reload
    systemctl --user enable "$SYSTEMD_NAME"
    ok "Service enabled (starts on login)"
  fi

  echo ""
  echo -e "${GREEN}${BOLD}Install complete!${NC}"
  echo "  ./daemon.sh start    Start now"
  echo "  ./daemon.sh logs     View logs"
}

cmd_uninstall() {
  local os="$(detect_os)"

  echo -e "${BOLD}Uninstalling telaude daemon...${NC}"

  cmd_stop 2>/dev/null || true

  if [[ "$os" == "macos" ]]; then
    if [[ -f "$LAUNCHD_PLIST" ]]; then
      launchctl bootout "gui/$(id -u)/$LAUNCHD_LABEL" 2>/dev/null || true
      rm -f "$LAUNCHD_PLIST"
      ok "Removed launchd service"
    else
      warn "No launchd service found"
    fi
  elif [[ "$os" == "linux" ]]; then
    if [[ -f "$SYSTEMD_UNIT" ]]; then
      systemctl --user disable "$SYSTEMD_NAME" 2>/dev/null || true
      rm -f "$SYSTEMD_UNIT"
      systemctl --user daemon-reload
      ok "Removed systemd service"
    else
      warn "No systemd service found"
    fi
  fi

  echo -e "${GREEN}Uninstall complete${NC} (logs preserved in $LOGS_DIR)"
}

cmd_start() {
  local os="$(detect_os)"

  if [[ "$os" == "macos" ]]; then
    [[ -f "$LAUNCHD_PLIST" ]] || { err "Not installed. Run './daemon.sh install' first"; exit 1; }
    launchctl kickstart "gui/$(id -u)/$LAUNCHD_LABEL"
  elif [[ "$os" == "linux" ]]; then
    [[ -f "$SYSTEMD_UNIT" ]] || { err "Not installed. Run './daemon.sh install' first"; exit 1; }
    systemctl --user start "$SYSTEMD_NAME"
  fi

  sleep 1
  cmd_status
}

cmd_stop() {
  local os="$(detect_os)"

  if [[ "$os" == "macos" ]]; then
    launchctl kill SIGTERM "gui/$(id -u)/$LAUNCHD_LABEL" 2>/dev/null && ok "Stopped" || warn "Not running"
  elif [[ "$os" == "linux" ]]; then
    systemctl --user stop "$SYSTEMD_NAME" 2>/dev/null && ok "Stopped" || warn "Not running"
  fi
}

cmd_restart() {
  cmd_stop 2>/dev/null || true
  sleep 2
  cmd_start
}

cmd_status() {
  local os="$(detect_os)"

  if [[ "$os" == "macos" ]]; then
    if [[ ! -f "$LAUNCHD_PLIST" ]]; then
      echo "Status: not installed"
      return
    fi
    if launchctl print "gui/$(id -u)/$LAUNCHD_LABEL" &>/dev/null; then
      echo -e "Status: ${GREEN}running${NC}"
      launchctl print "gui/$(id -u)/$LAUNCHD_LABEL" 2>/dev/null | grep -E "pid|state|last exit" || true
    else
      echo -e "Status: ${YELLOW}stopped${NC}"
    fi
  elif [[ "$os" == "linux" ]]; then
    if [[ ! -f "$SYSTEMD_UNIT" ]]; then
      echo "Status: not installed"
      return
    fi
    systemctl --user status "$SYSTEMD_NAME" --no-pager 2>/dev/null || true
  fi
}

cmd_logs() {
  local follow=true
  local lines=50

  while [[ $# -gt 0 ]]; do
    case "$1" in
      -n) lines="$2"; shift 2 ;;
      --no-follow) follow=false; shift ;;
      *) shift ;;
    esac
  done

  local logfile="$LOGS_DIR/telaude.log"
  if [[ ! -f "$logfile" ]]; then
    err "No logs found at $logfile"
    exit 1
  fi

  if [[ "$follow" == true ]]; then
    tail -f -n "$lines" "$logfile"
  else
    tail -n "$lines" "$logfile"
  fi
}

# --- Help ---
show_help() {
  cat << EOF
telaude daemon manager

Usage: daemon.sh <command> [options]

Commands:
  install    Build and register as system daemon
  uninstall  Stop and remove daemon registration
  start      Start the daemon
  stop       Stop the daemon
  restart    Restart the daemon
  status     Show daemon status
  logs       Tail log output (--no-follow for static, -n <lines>)

EOF
}

# --- Main ---
case "${1:-help}" in
  install)   cmd_install ;;
  uninstall) cmd_uninstall ;;
  start)     cmd_start ;;
  stop)      cmd_stop ;;
  restart)   cmd_restart ;;
  status)    cmd_status ;;
  logs)      shift; cmd_logs "$@" ;;
  help|--help|-h) show_help ;;
  *) err "Unknown command: $1"; show_help; exit 1 ;;
esac
