#!/usr/bin/env bash
set -euo pipefail
[[ $(uname -sm) == 'Linux x86_64' && $(node -p process.arch) == x64 && $(dpkg --print-architecture) == amd64 ]]
version=$(node -p 'require("./package.json").version')
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --retry 3 -o "$tmp/llama.tar.gz" https://github.com/ggml-org/llama.cpp/releases/download/b13000/llama-b13000-bin-ubuntu-x64.tar.gz
echo "a36d4c8c7e7cd80f6bef6d99289a6141d5adc6810c3854eaf3e0fe193179ed7a  $tmp/llama.tar.gz" | sha256sum -c -
tar -xzf "$tmp/llama.tar.gz" -C "$tmp"
node_modules/.bin/electron-builder --linux dir --x64 --publish never
pkg="$tmp/pkg"
app="$pkg/opt/Kernel"
llama="$app/resources/llama"
mkdir -p "$pkg"/{DEBIAN,opt,usr/bin,usr/share/applications,usr/share/pixmaps}
cp -a release/linux-unpacked "$app"
mkdir "$llama"
cp -P "$tmp/llama-b13000/"{llama-server,LICENSE,libggml*.so*,libllama.so*,libllama-common.so*,libllama-server-impl.so,libmtmd.so*} "$llama/"
"$llama/llama-server" --version
test -f "$app/resources/app.asar.unpacked/node_modules/node-pty/build/Release/pty.node"
test -x "$app/kernel"
ln -s /opt/Kernel/kernel "$pkg/usr/bin/kernel-ai"
install -m644 build/kernel.png "$pkg/usr/share/pixmaps/kernel-ai.png"
cat > "$pkg/usr/share/applications/kernel-ai.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Kernel
Exec=/opt/Kernel/kernel
Icon=kernel-ai
Terminal=false
Categories=Development;IDE;
StartupWMClass=forge-local-ai
DESKTOP
cat > "$pkg/DEBIAN/control" <<CONTROL
Package: kernel-local-ai
Version: $version
Architecture: amd64
Maintainer: Kernel <305501610+zxchm0nya@users.noreply.github.com>
Section: devel
Priority: optional
Depends: bash, libgtk-3-0, libnss3, libasound2, libxss1, libxtst6, libgbm1, libx11-xcb1, libdrm2, libatk-bridge2.0-0, libnotify4, libsecret-1-0, libstdc++6, libgomp1, libssl3, zlib1g, libzstd1, xdg-utils
Description: Kernel local AI desktop with a terminal and llama.cpp CPU runtime
CONTROL
chmod -R go-w,a+rX "$pkg"
# Electron's sandbox helper is root-owned in the installed Debian package.
chmod 4755 "$app/chrome-sandbox"
dpkg-deb --root-owner-group -Zxz -z4 --build "$pkg" "release/Kernel-$version-linux-x64.deb"
