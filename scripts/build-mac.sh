#!/bin/bash
set -euo pipefail
[[ $(uname -s) == Darwin ]] || { echo "Build on macOS" >&2; exit 1; }
arch=$(node -p 'process.arch')
version=$(node -p 'require("./package.json").version')
case "$arch" in
  arm64) folder=mac-arm64; digest=45beee869ac4b17626406e58dfc8bc94935aabe34551b235fd1fbf3f67e6fca2 ;;
  x64) folder=mac; digest=bfb6da6661087f965e53f23b3de8819f4a0bc64e4181c18da30160a2cad8af6e ;;
  *) exit 1 ;;
esac
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --retry 3 -o "$tmp/llama.tar.gz" "https://github.com/ggml-org/llama.cpp/releases/download/b13000/llama-b13000-bin-macos-$arch.tar.gz"
echo "$digest  $tmp/llama.tar.gz" | shasum -a 256 -c -
tar -xzf "$tmp/llama.tar.gz" -C "$tmp"

node_modules/.bin/electron-builder --mac dir "--$arch" --publish never
app="release/$folder/Kernel.app"
resources="$app/Contents/Resources"
mkdir -p "$resources/llama"
cp -P "$tmp/llama-b13000/"{llama-server,libggml*.dylib,libllama.*dylib,libllama-common.*dylib,libllama-server-impl.dylib,libmtmd*.dylib,LICENSE} "$resources/llama/"
find "$resources/llama" -type f \( -name "*.dylib" -o -name "llama-server" \) -exec codesign --force --sign - {} \;
pty="$resources/app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-$arch"
chmod +x "$pty/spawn-helper"
codesign --force --sign - "$pty/pty.node"
codesign --force --sign - "$pty/spawn-helper"
codesign --force --deep --sign - "$app"
codesign --verify --deep --strict "$app"

"$resources/llama/llama-server" --version
file="Kernel-$version-mac-$arch.dmg"
mkdir "$tmp/volume" "$tmp/mounted"
ditto "$app" "$tmp/volume/Kernel.app"
ln -s /Applications "$tmp/volume/Applications"
hdiutil create -ov -format UDZO -imagekey zlib-level=5 -volname Kernel -fs HFS+ -srcfolder "$tmp/volume" "release/$file"
hdiutil verify "release/$file"
hdiutil attach -nobrowse -readonly -mountpoint "$tmp/mounted" "release/$file"
trap 'hdiutil detach "$tmp/mounted" && rm -rf "$tmp"' EXIT
test "$(readlink "$tmp/mounted/Applications")" = /Applications
ditto "$tmp/mounted/Kernel.app" "$tmp/Kernel.app"
hdiutil detach "$tmp/mounted"
trap 'rm -rf "$tmp"' EXIT
codesign --verify --deep --strict "$tmp/Kernel.app"
"$tmp/Kernel.app/Contents/Resources/llama/llama-server" --version
node scripts/package-smoke.mjs "$tmp/Kernel.app/Contents/MacOS/Kernel"
KERNEL_TEST_EXECUTABLE="$tmp/Kernel.app/Contents/MacOS/Kernel" node --test scripts/attachments.e2e.mjs
(cd release && shasum -a 256 "$file" | tee "$file.sha256")
