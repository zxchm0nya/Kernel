"""Build the Ampere-only native companion on packaging hosts, never on a user's PC."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
windows = sys.platform == "win32"
platform = "windows-x86_64" if windows else "linux-x86_64"
ext = ".zip" if windows else ".tar.xz"
pins = json.loads((root / "server/providers/cuda-pins.json").read_text())
cache = Path(os.environ.get("KERNEL_BUILD_CACHE", root / ".build-cache/ampere"))
cache.mkdir(parents=True, exist_ok=True)
revision = "0636c6c5feff51c0108e7193002487090ede2d4b"


def unpack(url, archive, digest, dest):
    if not archive.exists():
        subprocess.run(["curl.exe" if windows else "curl", "-fsSL", "--retry", "3",
                        "--max-time", "600", "-o", str(archive), url], check=True)
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
            raise ValueError(f"Unexpected digest of {archive.name}")
    dest.mkdir(parents=True, exist_ok=True)
    subprocess.run(["tar", "-xf", str(archive), "--strip-components=1", "-C", str(dest)], check=True)


def build(work):
    cuda, source = work / "cuda", work / "source"
    unpack("https://codeload.github.com/penchopenchov/basalt-ampere/tar.gz/" + revision,
           cache / "ampere.tar.gz", "6a20f2aca16c0637184f0678d3b02de7aa645378f0fdda9a21ada8b777678268", source)
    for name, (version, win, linux) in pins.items():
        url = f"https://developer.download.nvidia.com/compute/cuda/redist/{name}/{platform}/{name}-{platform}-{version}-archive{ext}"
        unpack(url, cache / (name + ext), win if windows else linux, cuda)
    env = os.environ.copy()
    if windows:
        where = Path(os.environ["ProgramFiles(x86)"]) / "Microsoft Visual Studio/Installer/vswhere.exe"
        vs = subprocess.check_output([where, "-latest", "-products", "*", "-requires",
                                      "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"],
                                     text=True).strip()
        bat = Path(vs) / "VC/Auxiliary/Build/vcvars64.bat"
        output = subprocess.check_output(f'call "{bat}" && set', shell=True, text=True, errors="replace")
        for line in output.splitlines():
            key, eq, value = line.partition("=")
            if eq and key and " " not in key:
                env[key.upper()] = value
    elif (cuda / "lib").exists() and not (cuda / "lib64").exists():
        (cuda / "lib64").symlink_to("lib")
    env["PATH"] = os.pathsep.join([str(cuda / "bin"), env["PATH"], os.environ["PATH"]])
    env["CUDACXX"] = str(cuda / "bin" / ("nvcc.exe" if windows else "nvcc"))
    env["CUDA_PATH"] = str(cuda)
    ninja = shutil.which("ninja", path=env["PATH"])
    if not ninja:
        raise RuntimeError("Ninja is required for packaging")
    configure = ["cmake", "--fresh", "-S", source, "-B", work / "build", "-G", "Ninja",
                 "-DCMAKE_MAKE_PROGRAM="+ninja, "-DCMAKE_BUILD_TYPE=Release",
                 "-DCMAKE_CUDA_ARCHITECTURES=86", "-DBUILD_TESTING=OFF",
                 "-DCUDAToolkit_ROOT=" + str(cuda), "-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded"]
    for attempt in range(3):
        result = subprocess.run(configure, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        sys.stdout.buffer.write(result.stdout)
        if result.returncode == 0 or b"0xc0000005" not in result.stdout.lower():
            break
    result.check_returncode()
    for jobs in ("3","2","1","1"):
        # Ninja retains completed objects if the host compiler runs out of resources.
        result = subprocess.run(["cmake", "--build", work / "build", "--target", "basalt", "-j", jobs, "--", "-k", "0"], env=env)
        if result.returncode == 0:
            break
    result.check_returncode()
    dest = root / "generated/basalt-ampere"
    (dest / "bin").mkdir(parents=True, exist_ok=True)
    shutil.copy2(source / "bin" / ("basalt.exe" if windows else "basalt"), dest / "bin")
    for item in ["serve", "tools", "data"]:
        shutil.copytree(source / item, dest / item, dirs_exist_ok=True, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    for item in ["LICENSE", "THIRD_PARTY_LICENSES", "requirements.txt"]:
        shutil.copy2(source / item, dest)
    shutil.copy2(root / "ci/ampere-requirements.lock", dest)
    (dest / "revision").write_text(revision)


with tempfile.TemporaryDirectory(prefix="kernel-ampere-") as directory:
    build(Path(directory))
