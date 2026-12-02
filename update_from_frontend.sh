#!/usr/bin/env bash
# Copies the shared app files from ../frontend after you change the laptop app, so both versions stay the same.
set -e
cd "$(dirname "$0")"
cp ../frontend/app.js ../frontend/prompts.js ../frontend/questionnaires.js ../frontend/motivation.js .
cp ../frontend/img/*.png img/
echo "Copied. If you changed style.css in frontend, copy it too and re-add the 'participant web version' block at its end."
