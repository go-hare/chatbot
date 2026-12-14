#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

BUILDER_NAME="chatbot-multiarch"
REGISTRY="${IMAGE_REGISTRY:-docker.io}"
OWNER="${IMAGE_OWNER:-${GHCR_OWNER:-}}"
TAG=""
PLATFORMS="linux/amd64,linux/arm64"
TAG_LATEST=1
DO_PUSH=0

usage() {
  cat <<'EOF'
Usage: publish-docker.sh [options]

Build and optionally push multi-arch ChatBot backend images (im + gateway) to a Docker registry.
Defaults to --dry-run unless --push is explicitly provided.

Options:
  --registry <host>        Registry host (default: docker.io; or ghcr.io, etc.)
  --owner <owner>          Registry namespace/user (or set IMAGE_OWNER / GHCR_OWNER; auto-lowercased)
  --tag <tag>              Image tag (default: vYYYYMMDD-<git-short-sha>)
  --platforms <platforms>  Target platforms (default: linux/amd64,linux/arm64)
  --no-latest              Do not also tag/push :latest
  --push                   Build and push multi-arch manifests to the registry
  --dry-run                Print resolved buildx commands without pushing (default)
  -h, --help               Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --registry)
      [[ $# -ge 2 ]] || { echo "Error: --registry requires a value" >&2; exit 2; }
      REGISTRY="$2"
      shift 2
      ;;
    --owner)
      [[ $# -ge 2 ]] || { echo "Error: --owner requires a value" >&2; exit 2; }
      OWNER="$2"
      shift 2
      ;;
    --tag)
      [[ $# -ge 2 ]] || { echo "Error: --tag requires a value" >&2; exit 2; }
      TAG="$2"
      shift 2
      ;;
    --platforms)
      [[ $# -ge 2 ]] || { echo "Error: --platforms requires a value" >&2; exit 2; }
      PLATFORMS="$2"
      shift 2
      ;;
    --no-latest)
      TAG_LATEST=0
      shift
      ;;
    --push)
      DO_PUSH=1
      shift
      ;;
    --dry-run)
      DO_PUSH=0
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ -z "$OWNER" ]]; then
  echo "Error: --owner or GHCR_OWNER is required" >&2
  exit 2
fi

OWNER="$(printf '%s' "$OWNER" | tr '[:upper:]' '[:lower:]')"
if [[ ! "$OWNER" =~ ^[a-z0-9][a-z0-9._-]*$ ]]; then
  echo "Error: invalid GHCR owner: $OWNER" >&2
  exit 2
fi

GIT_SHORT_SHA="$(git -C "$BACKEND_DIR" rev-parse --short HEAD 2>/dev/null || echo "nogit")"
GIT_REV="$(git -C "$BACKEND_DIR" rev-parse HEAD 2>/dev/null || echo "unknown")"
CREATED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

if [[ -z "$TAG" ]]; then
  TAG="v$(date +%Y%m%d)-${GIT_SHORT_SHA}"
fi

ensure_builder() {
  if ! docker buildx version >/dev/null 2>&1; then
    echo "Error: docker buildx is required for multi-arch builds" >&2
    exit 1
  fi
  if docker buildx inspect "$BUILDER_NAME" >/dev/null 2>&1; then
    docker buildx inspect --bootstrap "$BUILDER_NAME" >/dev/null
  else
    docker buildx create --name "$BUILDER_NAME" --driver docker-container --bootstrap >/dev/null
  fi
}

build_target() {
  local target="$1"
  local reg="${REGISTRY%/}"
  local image="${reg}/${OWNER}/chatbot-${target}"
  local cmd=(
    docker buildx build
    --builder "$BUILDER_NAME"
    --platform "$PLATFORMS"
    --target "$target"
    --file "${BACKEND_DIR}/Dockerfile"
    --label "org.opencontainers.image.revision=${GIT_REV}"
    --label "org.opencontainers.image.created=${CREATED_AT}"
    -t "${image}:${TAG}"
  )
  if [[ "$TAG_LATEST" -eq 1 && "$TAG" != "latest" ]]; then
    cmd+=(-t "${image}:latest")
  fi
  cmd+=(--push "$BACKEND_DIR")

  if [[ "$DO_PUSH" -eq 1 ]]; then
    echo "==> Building and pushing ${image}:${TAG} (${PLATFORMS})"
    "${cmd[@]}"
  else
    printf '[dry-run] '
    printf '%q ' "${cmd[@]}"
    printf '\n'
  fi
}

if [[ "$DO_PUSH" -eq 1 ]]; then
  ensure_builder
else
  echo "[dry-run] Builder: ${BUILDER_NAME} (driver: docker-container)"
  echo "[dry-run] Owner: ${OWNER} | Tag: ${TAG} | Platforms: ${PLATFORMS} | Latest: ${TAG_LATEST}"
fi

build_target im
build_target gateway
