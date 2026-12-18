#!/bin/sh
set -eu

root=$(CDPATH= cd -P "$(dirname "$0")" && pwd)
system=$(uname -s)

find_client() {
    if [ "$system" = Darwin ]; then
        for app in "$HOME/Applications/哔哩哔哩.app" "/Applications/哔哩哔哩.app"; do
            if [ -f "$app/Contents/Resources/app.asar" ]; then
                printf '%s\n' "$app"
                return
            fi
        done
    else
        launcher=$(command -v bilibili || true)
        if [ -n "$launcher" ]; then
            launcher=$(readlink -f "$launcher")
            set -- "$(dirname "$launcher")/.." "$(dirname "$launcher")"
        fi
        for app in "$@" "$HOME/.local/opt/bilibili" /opt/bilibili /opt/apps/io.github.msojocs.bilibili/files /usr/lib/bilibili; do
            if [ -f "$app/app/app.asar" ] || [ -f "$app/resources/app.asar" ]; then
                (cd -P "$app" && pwd)
                return
            fi
        done
    fi
}

if [ "${1:-}" = --locate ]; then
    find_client
    exit
fi

app=${1:-$(find_client)}
if [ -z "$app" ]; then
    echo '未找到哔哩哔哩，请运行 sh setup.sh "客户端目录或 .app 路径"。' >&2
    exit 1
fi
if [ "$system" = Darwin ]; then
    runtime="$app/Contents/MacOS/哔哩哔哩"
elif [ -f "$app/app/app.asar" ]; then
    runtime="$app/electron/electron"
else
    runtime="$app/bilibili"
fi
if [ ! -x "$runtime" ]; then
    echo "找不到客户端运行程序 $runtime，请检查安装目录。" >&2
    exit 1
fi
export ELECTRON_RUN_AS_NODE=1 ELECTRON_NO_ASAR=1
exec "$runtime" "$root/scripts/install.js" --app "$app"
