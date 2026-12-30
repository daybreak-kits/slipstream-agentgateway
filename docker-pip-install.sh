#!/bin/sh
# Build-time Python dependency installer. Runtime entrypoints cannot do this
# job: application imports and uvicorn must already exist in the image.
set -u

OFFICIAL_INDEX=https://pypi.org/simple
DOMESTIC_INDEX=https://mirrors.cloud.tencent.com/pypi/simple

primary=${PIP_INDEX_URL:-$OFFICIAL_INDEX}
fallback=${PIP_FALLBACK_INDEX_URL-auto}
# `auto` means the built-in pair. An explicitly selected primary index is
# respected on its own so private registries never silently fall back to a
# public mirror; pass PIP_FALLBACK_INDEX_URL explicitly to pair one with a fallback.
if [ "$fallback" = auto ]; then
  if [ -n "${PIP_INDEX_URL:-}" ]; then
    fallback=
  else
    fallback=$DOMESTIC_INDEX
  fi
fi

read_timeout=${PIP_TIMEOUT_SECONDS:-15}
primary_deadline=${PIP_PRIMARY_TIMEOUT_SECONDS:-45}
fallback_deadline=${PIP_FALLBACK_TIMEOUT_SECONDS:-300}
python_bin=${PIP_PYTHON_BIN:-python}

attempt() {
  name=$1
  index=$2
  deadline=$3
  shift 3
  printf 'slipstream-pip: %s source %s (overall deadline %ss, socket timeout %ss)\n' \
    "$name" "$index" "$deadline" "$read_timeout"
  # pip's socket timeout alone does not catch a source that keeps trickling bytes.
  # GNU timeout bounds the whole attempt and terminates any lingering pip process.
  timeout --signal=TERM --kill-after=5s "${deadline}s" \
    "$python_bin" -m pip install \
      --no-cache-dir --disable-pip-version-check --no-input \
      --timeout "$read_timeout" --retries 0 \
      --index-url "$index" "$@"
}

attempt primary "$primary" "$primary_deadline" "$@"
primary_status=$?
if [ "$primary_status" -eq 0 ]; then
  exit 0
fi

case "$primary_status" in
  124|137) primary_reason="timed out after ${primary_deadline}s" ;;
  *) primary_reason="failed with exit code $primary_status" ;;
esac
printf 'slipstream-pip: primary source %s; ' "$primary_reason" >&2
if [ -z "$fallback" ]; then
  printf 'no fallback configured.\n' >&2
  exit "$primary_status"
fi
printf 'switching to fallback.\n' >&2

attempt fallback "$fallback" "$fallback_deadline" "$@"
fallback_status=$?
if [ "$fallback_status" -eq 0 ]; then
  exit 0
fi
printf 'slipstream-pip: fallback source failed with exit code %s.\n' "$fallback_status" >&2
exit "$fallback_status"
