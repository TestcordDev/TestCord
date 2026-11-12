#!/usr/bin/env python3
"""Publish build artifacts as a GitLab release.

The instance's package registry and /uploads endpoint return HTTP 500, so
artifacts live in the testcord-builds repository (one orphan branch per
release) and the release's asset links point at its raw files.

Env:
  RELEASE_SOURCE_DIR   directory whose files become the release assets, or
  RELEASE_ARTIFACTS    comma-separated "local/path:asset-name" pairs
  RELEASE_BRANCH_PREFIX  prefix for the builds branch ("" or e.g. "testaller-")
  BUILDS_REPO          builds repository URL
  TESTCORD_RELEASE_TOKEN  optional PAT; falls back to CI_JOB_TOKEN
"""
import json
import os
import pathlib
import shutil
import subprocess
import sys
import urllib.error
import urllib.request

API = os.environ["CI_API_V4_URL"]
PROJECT = os.environ["CI_PROJECT_ID"]
SHA = os.environ["CI_COMMIT_SHA"]
TAG = os.environ.get("CI_COMMIT_TAG") or "latest"
PREFIX = os.environ.get("RELEASE_BRANCH_PREFIX", "")
BRANCH = PREFIX + TAG
BUILDS = os.environ.get("BUILDS_REPO", "https://git.testcord.dev/testcord-devs/testcord-builds.git")
BUILDS_WEB = BUILDS[:-4] if BUILDS.endswith(".git") else BUILDS
PAT = os.environ.get("TESTCORD_RELEASE_TOKEN")
JOB = os.environ.get("CI_JOB_TOKEN", "")
AUTH_HEADER = {"PRIVATE-TOKEN": PAT} if PAT else {"JOB-TOKEN": JOB}


def git(*args, cwd):
    subprocess.run(["git", *args], cwd=cwd, check=True)


def api(method, path, payload=None):
    body = json.dumps(payload).encode() if payload is not None else None
    headers = dict(AUTH_HEADER)
    headers["Content-Type"] = "application/json"
    # Cloudflare's bot rule (error 1010) rejects python-urllib's default UA.
    headers["User-Agent"] = "Testcord-Migration/1.0"
    req = urllib.request.Request(f"{API}/projects/{PROJECT}{path}", data=body, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def main():
    artifacts = []
    source_dir = os.environ.get("RELEASE_SOURCE_DIR")
    if source_dir:
        for f in sorted(pathlib.Path(source_dir).iterdir()):
            if f.is_file():
                artifacts.append((f, f.name))
    for pair in os.environ.get("RELEASE_ARTIFACTS", "").split(","):
        if pair.strip():
            src, name = pair.split(":", 1)
            artifacts.append((pathlib.Path(src), name))
    if not artifacts:
        sys.exit("no artifacts to publish")

    work = pathlib.Path("release-builds")
    if work.exists():
        shutil.rmtree(work)
    user = "oauth2" if PAT else "gitlab-ci-token"
    secret = PAT or JOB
    auth_url = BUILDS.replace("https://", f"https://{user}:{secret}@", 1)
    # No clone: each release is a fresh orphan branch, so pulling the whole
    # builds history just adds a large, flaky download in front of every push.
    work.mkdir()
    git("init", cwd=work)
    git("remote", "add", "origin", auth_url, cwd=work)
    git("config", "user.name", "testcord-ci", cwd=work)
    git("config", "user.email", "ci@testcord.dev", cwd=work)
    git("checkout", "--orphan", BRANCH, cwd=work)
    for item in work.iterdir():
        if item.name == ".git":
            continue
        shutil.rmtree(item) if item.is_dir() else item.unlink()
    for src, name in artifacts:
        shutil.copy2(src, work / name)
    (work / "BUILD_INFO.txt").write_text(f"Build {SHA}\nsource: {os.environ.get('CI_PROJECT_URL')}/-/commit/{SHA}\n")
    git("add", "-A", cwd=work)
    git("commit", "-m", f"Build {TAG} {SHA[:9]}", cwd=work)
    # the host sits behind Cloudflare and intermittently answers 502/522
    import time
    for attempt in range(4):
        try:
            git("push", "--force", "origin", f"{BRANCH}:{BRANCH}", cwd=work)
            break
        except subprocess.CalledProcessError:
            if attempt == 3:
                raise
            time.sleep(10)

    raw = f"{BUILDS_WEB}/-/raw/{BRANCH}/"
    links = [{"name": name, "url": raw + name, "direct_asset_url": raw + name, "link_type": "other"}
             for _, name in artifacts]
    payload = {
        "tag_name": TAG,
        "name": f"{os.environ.get('CI_PROJECT_TITLE', 'Testcord')} {TAG} {SHA[:9]}",
        "description": f"Automated build of {SHA}\nAssets: {BUILDS_WEB}/-/tree/{BRANCH}",
        "assets": {"links": links},
    }
    code, _ = api("GET", f"/releases/{TAG}")
    if code == 200 and not os.environ.get("CI_COMMIT_TAG"):
        # rolling latest: move the tag so installers resolve the new commit
        api("DELETE", f"/releases/{TAG}")
        api("DELETE", f"/repository/tags/{TAG}")
        code = 404
    if code == 200:
        code, out = api("PUT", f"/releases/{TAG}", payload)
    else:
        # A stale tag from an older release would otherwise be reused, leaving
        # installers resolving the previous commit's hash.
        if not os.environ.get("CI_COMMIT_TAG"):
            api("DELETE", f"/repository/tags/{TAG}")
        payload["ref"] = SHA
        code, out = api("POST", "/releases", payload)
    if code not in (200, 201):
        sys.exit(f"release failed: {code} {out[:400]!r}")
    print(f"Published {TAG} with {len(links)} assets on {BUILDS_WEB}/-/tree/{BRANCH}")


if __name__ == "__main__":
    main()
