#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
TOOLS_DIR="${ROOT_DIR}/.tools/xcodegen"
VERSION="2.45.4"
EXPECTED_SHA256="090ec29491aad50aec10631bf6e62253fed733c50f3aab0f5ffc86bc170bdbef"
INSTALL_DIR="${TOOLS_DIR}/${VERSION}"
ZIP_PATH="${INSTALL_DIR}/xcodegen.zip"
EXTRACT_DIR="${INSTALL_DIR}/xcodegen"
BINARY_PATH="${EXTRACT_DIR}/bin/xcodegen"
DOWNLOAD_URL="https://github.com/yonaskolb/XcodeGen/releases/download/${VERSION}/xcodegen.zip"

mkdir -p "${INSTALL_DIR}"

if [[ -x "${BINARY_PATH}" ]]; then
  echo "${BINARY_PATH}"
  exit 0
fi

rm -f "${ZIP_PATH}"
rm -rf "${EXTRACT_DIR}"

curl --fail --location --silent --show-error \
  "${DOWNLOAD_URL}" \
  --output "${ZIP_PATH}"

ACTUAL_SHA256="$(shasum -a 256 "${ZIP_PATH}" | awk '{print $1}')"
if [[ "${ACTUAL_SHA256}" != "${EXPECTED_SHA256}" ]]; then
  echo "xcodegen checksum mismatch: expected ${EXPECTED_SHA256}, got ${ACTUAL_SHA256}" >&2
  exit 1
fi

unzip -q "${ZIP_PATH}" -d "${INSTALL_DIR}"

if [[ ! -x "${BINARY_PATH}" ]]; then
  echo "xcodegen binary was not found after extraction: ${BINARY_PATH}" >&2
  exit 1
fi

echo "${BINARY_PATH}"
