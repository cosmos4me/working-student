#!/bin/sh
set -eu
: "${ENERGY_ACCESS_PASSWORD:?Set ENERGY_ACCESS_PASSWORD}"
: "${ENERGY_ORIGIN_SECRET:?Set ENERGY_ORIGIN_SECRET}"
: "${ENERGY_APP_DATA:?Set ENERGY_APP_DATA}"
"$ENERGY_PYTHON" -c 'import pandas, openpyxl, xlrd, formulas'
mkdir -p "$ENERGY_APP_DATA"
if [ "$(id -u)" = "0" ]; then
  chown node:node "$ENERGY_APP_DATA"
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
