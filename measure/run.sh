#!/bin/zsh
# run.sh <name> <rig query> [Measure args...]
#   ./run.sh L2-drain 'camera=1&rezero=280&nocursor=1&lead=2&drain=0.5'
# Serves example/out (build it first: bun run build), opens it in an isolated Chrome app window filling the
# screen, plays runs/path.csv through it as real mouse events, and saves the run to runs/<name>. The cursor
# moves on its own for about a minute: leave the mouse alone.
set -e
here=${0:A:h}
name=$1; query=$2; shift 2
[ -n "$name" ] && [ -n "$query" ] || { echo "usage: run.sh <name> <rig query>"; exit 1; }
port=${PORT:-4401}
app=${APP:-$HOME/Applications/Hyperpointer Measure.app}
mkdir -p $here/runs
[ -f $here/runs/path.csv ] || bun $here/path.ts 2 $here/runs/path.csv
if ! curl -sf -o /dev/null "http://127.0.0.1:$port/"; then
  (cd $here/../example/out && nohup python3 -m http.server $port --bind 127.0.0.1 >/dev/null 2>&1 &)
  sleep 1
  curl -sf -o /dev/null "http://127.0.0.1:$port/" || { echo "rig server on $port did not start"; exit 1; }
fi
profile=$here/runs/.chrome
pkill -f "user-data-dir=$profile" 2>/dev/null || true
sleep 1
open -na "Google Chrome" --args --user-data-dir=$profile --no-first-run --no-default-browser-check \
  --app="http://127.0.0.1:$port/?$query" --window-position=0,0 --window-size=1470,956
sleep 4
rm -rf $here/runs/$name
open -W -n "$app" --args out=$here/runs/$name path=$here/runs/path.csv rect=0,150,1470,806 "$@"
pkill -f "user-data-dir=$profile" 2>/dev/null || true
tail -1 $here/runs/$name/log.txt
