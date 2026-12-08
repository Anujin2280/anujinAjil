#!/usr/bin/env bash
set -euo pipefail

if [[ ! -t 0 ]]; then
  printf 'Run this command in an interactive terminal.\n' >&2
  exit 1
fi

read -rs -p 'Inkwell password: ' password
printf '\n' >&2
read -rs -p 'Confirm password: ' confirmation
printf '\n' >&2
if [[ "$password" != "$confirmation" ]]; then
  printf 'Passwords do not match.\n' >&2
  exit 1
fi

cd "$(dirname "$0")/.."
printf '%s' "$password" | node --input-type=module -e '
  import {buffer} from "node:stream/consumers";
  import {hashPassword} from "./app/server/passwords.mjs";
  try {
    console.log(await hashPassword((await buffer(process.stdin)).toString("utf8")));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
'
