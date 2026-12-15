#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "============================================================"
echo "  1C-to-1R — კლინიკური ვებ-ეკრანი (READ-ONLY რეჟიმი)"
echo "============================================================"

if ! command -v node >/dev/null 2>&1; then
  echo "[შეცდომა] Node.js ვერ მოიძებნა! დააყენეთ Node.js v22.6+ ან v24 LTS (https://nodejs.org/)."
  exit 1
fi

if [ ! -f ".env" ]; then
  cp .env.example .env
  echo "[ყურადღება] შეიქმნა .env ფაილი. გაწერეთ ODATA_URL, ODATA_USER და ODATA_PASSWORD .env-ში და ხელახლა გაუშვით ./start-linux.sh"
  exit 0
fi

if [ ! -d "node_modules" ]; then
  echo "[1/2] ბიბლიოთეკების დაყენება (npm install)..."
  npm install
fi

echo "[2/2] ვებ-ეკრანის აწყობა და სერვერის ჩართვა http://127.0.0.1:3001 ..."
npm start
