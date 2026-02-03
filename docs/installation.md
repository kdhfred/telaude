# telaude Installation Guide

> Claude Code reads this file and walks you through setup interactively.

## For Humans

Clone this project, open Claude Code in the telaude directory, and say:

```
set up https://github.com/kdhfred/telaude
```

That's it. The rest below is for Claude Code to read — you can skip it.

---

## For Claude

When the user asks to set up telaude, follow the steps below in order. Ask the user necessary questions at each step and create files based on their responses.

### Step 0: Check Prerequisites

Run the following commands to verify the environment:

```bash
node -v    # Must be 20 or higher
pnpm -v    # Must be installed
claude --version  # CLI must be installed and authenticated
```

If any check fails, guide the user:
- node: Install from [nodejs.org](https://nodejs.org)
- pnpm: `npm install -g pnpm`
- claude: Refer to [Claude Code docs](https://docs.anthropic.com/en/docs/claude-code)

### Step 1: Install Dependencies and Build

```bash
pnpm install && pnpm build
```

### Step 2: Configure Environment Variables (.env)

Refer to `.env.example` and ask the user for the required values, then create the `.env` file.

#### Required — Must ask the user

| Variable | Description | How to obtain |
|----------|-------------|---------------|
| `BOT_TOKEN` | Telegram bot token | Create a bot via [@BotFather](https://t.me/BotFather) and copy the token. Must be in `<id>:<hash>` format |
| `ALLOWED_USER_IDS` | Allowed Telegram user IDs | Send any message to [@userinfobot](https://t.me/userinfobot) to get your ID. Comma-separated for multiple users |

If the user hasn't created a bot yet:
1. Search for [@BotFather](https://t.me/BotFather) on Telegram
2. Send `/newbot`
3. Enter bot name and username
4. Copy the token

If the user doesn't know their user ID:
1. Search for [@userinfobot](https://t.me/userinfobot) on Telegram
2. Send any message
3. Copy the `Id: 123456789` number

#### Optional — Only ask if the user wants to change defaults

| Variable | Default | Description |
|----------|---------|-------------|
| `DEFAULT_MODEL` | `opus` | Default Claude model (`opus`, `sonnet`, `haiku`) |
| `DEFAULT_CWD` | Project directory | Default working directory for Claude |
| `MAX_BUDGET_USD` | `5` | Max budget per query (USD) |
| `PERMISSION_MODE` | `acceptEdits` | Tool approval mode (see below) |
| `STREAM_THROTTLE_MS` | `1500` | Minimum interval between Telegram message updates (ms) |
| `DB_PATH` | `telaude.db` | SQLite DB file path |
| `TIMEZONE` | System timezone | IANA timezone (e.g., `Asia/Seoul`) |
| `APPROVAL_TIMEOUT_MS` | `300000` | Tool approval timeout (ms, default 5 min) |
| `TMP_DIR` | `.telaude-photos` | Temporary directory for photo downloads |
| `ADDITIONAL_DIRECTORIES` | — | Additional directories Claude can access (comma-separated) |

**Permission Mode:**
- `default` — Approval required for all tool usage
- `acceptEdits` — File edits auto-approved, only Bash commands need approval (recommended)
- `bypassPermissions` — All tools auto-approved (use with caution)

#### Example .env file

```
BOT_TOKEN=123456:ABC-DEF...
ALLOWED_USER_IDS=987654321
DEFAULT_MODEL=sonnet
DEFAULT_CWD=/Users/me/Workspace
MAX_BUDGET_USD=5
PERMISSION_MODE=acceptEdits
STREAM_THROTTLE_MS=1500
DB_PATH=telaude.db
TIMEZONE=Asia/Seoul
```

### Step 3: Configure Claude Code Permissions

Create `.claude/settings.local.json` to pre-approve common commands used by the bot:

```json
{
  "permissions": {
    "allow": [
      "Bash(git:*)",
      "Bash(node:*)",
      "Bash(pnpm:*)",
      "Bash(npx:*)",
      "Bash(npm info:*)",
      "Bash(claude:*)",
      "Bash(curl:*)",
      "Bash(chmod:*)",
      "Bash(bash:*)",
      "Bash(echo:*)",
      "Bash(printf:*)",
      "Bash(ls:*)",
      "Bash(grep:*)",
      "Bash(tree:*)",
      "WebSearch",
      "WebFetch(domain:grammy.dev)",
      "WebFetch(domain:core.telegram.org)",
      "WebFetch(domain:docs.anthropic.com)",
      "WebFetch(domain:docs.claude.com)",
      "WebFetch(domain:www.npmjs.com)",
      "WebFetch(domain:github.com)"
    ]
  },
  "enableAllProjectMcpServers": true
}
```

### Step 4: Optional Features

Ask the user about the following two options:

#### Do you need browser automation?

If the user needs web scraping, screenshots, etc., set up Playwright MCP.

Create `.mcp.json`:

```json
{
  "mcpServers": {
    "playwright": {
      "command": "npx",
      "args": ["@playwright/mcp"]
    }
  }
}
```

Install Playwright if needed:
```bash
pnpm add -D @playwright/mcp
```

#### Do you need access to additional directories?

If Claude needs to access paths outside the project directory (e.g., Obsidian vault, other projects), add them to `ADDITIONAL_DIRECTORIES` in `.env`, comma-separated:

```
ADDITIONAL_DIRECTORIES=/Users/me/obsidian-vault,/Users/me/other-project
```

### Step 5: Guide the User on Running

Tell the user how to run the bot:

```bash
# Development mode (auto-reload on file changes)
pnpm dev

# Production — register as daemon (auto-start on login, auto-restart on crash)
./daemon.sh install
./daemon.sh start
```

Also share daemon management commands:

| Command | Description |
|---------|-------------|
| `./daemon.sh install` | Build and register as system daemon |
| `./daemon.sh start` | Start the daemon |
| `./daemon.sh stop` | Stop the daemon |
| `./daemon.sh restart` | Restart the daemon |
| `./daemon.sh status` | Show daemon status |
| `./daemon.sh logs` | Tail logs in real-time |
| `./daemon.sh uninstall` | Unregister the daemon |
