#!/bin/bash
# Background runner for the calendar auto-sync, managed by launchd.
# Starts the Next.js app and the calendar watcher together, so tasks reshuffle
# around real Google Calendar changes without a terminal open. Logs to
# ~/Library/Logs/priority-scheduler/. Stop/remove: see README "Run in background".
export PATH="/opt/homebrew/bin:$PATH"

PROJECT="$HOME/ClaudeCode/priority-scheduler"
LOGDIR="$HOME/Library/Logs/priority-scheduler"
mkdir -p "$LOGDIR"
cd "$PROJECT" || exit 1

# If we left an app running on :3000 from a previous launch, clear it first.
existing=$(lsof -tiTCP:3000 -sTCP:LISTEN 2>/dev/null)
[ -n "$existing" ] && kill $existing 2>/dev/null

# Start the app in the background; kill it if this script exits (launchd restart).
npm run dev >>"$LOGDIR/app.log" 2>&1 &
APP_PID=$!
trap 'kill $APP_PID 2>/dev/null' EXIT

# Wait for the app to accept connections before starting the watcher.
for i in $(seq 1 60); do
  curl -s -o /dev/null http://localhost:3000 && break
  sleep 1
done

# Run the watcher in the foreground so launchd tracks this process as alive.
npm run watch >>"$LOGDIR/watch.log" 2>&1
