#!/usr/bin/env bash
# Read-only: where the disk space is.
echo "== df"; df -h / | tail -1
echo "== top of /"; sudo -n du -xh --max-depth=1 / 2>/dev/null | sort -h | tail -12
echo "== /var, /opt, /usr top"; sudo -n du -xh --max-depth=2 /var /opt /usr/local 2>/dev/null | sort -h | tail -12
echo "== home"; du -xh --max-depth=1 "$HOME" 2>/dev/null | sort -h | tail -10
echo "== docker"; (docker system df 2>/dev/null || echo "no docker access") | head -8
echo "== big files over 2 GB"; sudo -n find / -xdev -type f -size +2G -printf '%s %p\n' 2>/dev/null | sort -n | tail -8 | awk '{printf "%.1f GB %s\n",$1/1e9,$2}'
