#!/bin/sh
set -eu

# TPM only runs *.tmux files at the repository root.
repo_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec "$repo_dir/tmux-plugin/tmux-copilot.tmux"
