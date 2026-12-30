"""One-off 1.0.1 staging. No execution of downloaded data, tag creation or publication."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile

REPO = "zxchm0nya/Kernel"
BASE = "repos/" + REPO
DRAFT = "/releases/504077175"
FILES = {
    "community": {
        "Kernel-windows-x64": ("Kernel Setup 1.0.1.exe", "Kernel-Setup.exe"),
        "Kernel-linux-x64": ("Kernel-1.0.1-linux-x64.deb",) * 2,
    },
    "macos": {f"Kernel-mac-{arch}": (f"Kernel-1.0.1-mac-{arch}.dmg",) * 2 for arch in ("arm64", "x64")},
}


def check(condition, message):
    if not condition:
        raise ValueError(message)


def api(route):
    return json.loads(subprocess.check_output(["gh", "api", BASE + route]))


def draft(sha):
    check(api("/git/ref/heads/main")["object"]["sha"] == sha, "main has changed")
    release = api(DRAFT)
    check(release["draft"] and release["target_commitish"] == sha and release["tag_name"] == "1.0.1" and release["name"] == "Kernel 1.0.1",
          "Unexpected release")
    return release["assets"]


def digest(file):
    with file.open("rb") as stream:
        return "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()


def collect(root, sha):
    result = {}
    for workflow, targets in FILES.items():
        run_id = os.environ[workflow.upper()]
        check(run_id.isdecimal(), "Invalid run")
        route = "/actions/runs/" + run_id
        run = api(route)
        check(run["repository"]["id"] == 1516418234 and run["head_repository"]["id"] == 1516418234
              and run["event"] == "push" and run["head_branch"] == "main" and run["head_sha"] == sha
              and run["path"] == f".github/workflows/{workflow}.yml" and run["conclusion"] == "success",
              "Expected successful main push at the current commit")
        jobs = api(route + "/jobs")["jobs"]
        check(len(jobs) == (3 if workflow == "community" else 2) and
              all(job["conclusion"] == "success" for job in jobs), "Missing checks")
        artifacts = api(route + "/artifacts")["artifacts"]
        check(sorted(item["name"] for item in artifacts) == sorted(targets), "Unexpected artifacts")
        for item in artifacts:
            source, name = targets[item["name"]]
            archive = root / "artifact.zip"
            check(not item["expired"] and item["workflow_run"]["head_sha"] == sha, "Stale artifact")
            with archive.open("wb") as stream:
                subprocess.run(["gh", "api", BASE + "/actions/artifacts/" + str(item["id"]) + "/zip"],
                               stdout=stream, check=True)
            check(digest(archive) == item["digest"], "Artifact digest mismatch")
            with zipfile.ZipFile(archive) as z:
                check(z.namelist() == [source] and 50_000_000 < z.getinfo(source).file_size < 500_000_000,
                      "Unexpected installer")
                with z.open(source) as src, (root / name).open("xb") as dest:
                    shutil.copyfileobj(src, dest)
            result[name] = digest(root / name)
            print(name, result[name], flush=True)
    return result


def stage():
    sha = os.environ["GITHUB_SHA"]
    check(os.environ["GITHUB_REPOSITORY"] == REPO and api("")["id"] == 1516418234, "Wrong repository")
    draft(sha)
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        expected = collect(root, sha)
        existing = {a["name"]: a["digest"] for a in draft(sha)}
        check(existing.items() <= expected.items(), "Existing assets differ, refusing to replace them")
        for name in expected.keys() - existing.keys():
            draft(sha)
            # Send credentials only to GitHub's fixed upload host, with no redirects.
            conn = http.client.HTTPSConnection("uploads.github.com", timeout=180)
            try:
                file = root / name
                with file.open("rb") as stream:
                    conn.request("POST", "/" + BASE + DRAFT + "/assets?name=" + name, body=stream, headers={
                        "Authorization": "Bearer " + os.environ["GH_TOKEN"],
                        "User-Agent": "Kernel-Release",
                        "Content-Type": "application/octet-stream",
                        "Content-Length": str(file.stat().st_size),
                    })
                response = conn.getresponse()
                check(response.status == 201, f"Upload failed: HTTP {response.status}")
                check(json.load(response)["digest"] == expected[name], "Upload mismatch")
            finally:
                conn.close()
        check({a["name"]: a["digest"] for a in draft(sha)} == expected, "Uploaded digest mismatch")


if __name__ == "__main__":
    stage()
