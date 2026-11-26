#!/usr/bin/env python3
"""Publish build artifacts to testcord-builds and (for releases) GitLab Releases.

The instance's package registry, /uploads endpoint, and job artifacts upload
endpoint return HTTP 500, so artifacts live in the testcord-builds repository
(one orphan branch per source branch or release tag) and release asset links
point at its raw files.

Env:
  RELEASE_SOURCE_DIR      directory whose files become the release assets, or
  RELEASE_ARTIFACTS       comma-separated "local/path:asset-name" pairs
  RELEASE_BRANCH_PREFIX   prefix for the builds branch ("" or e.g. "testaller-")
  RELEASE_NOTES_FILE      optional markdown file prepended to release description
  BUILDS_REPO             builds repository URL
  TESTCORD_RELEASE_TOKEN  optional PAT; falls back to CI_JOB_TOKEN
"""
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

API = os.environ["CI_API_V4_URL"]
PROJECT = os.environ["CI_PROJECT_ID"]
SHA = os.environ["CI_COMMIT_SHA"]
COMMIT_TAG = os.environ.get("CI_COMMIT_TAG", "")
COMMIT_BRANCH = os.environ.get("CI_COMMIT_BRANCH", "")
REF_NAME = COMMIT_TAG or COMMIT_BRANCH or os.environ.get("CI_COMMIT_REF_NAME", "latest")
IS_MAIN = not COMMIT_TAG and COMMIT_BRANCH == "main"
IS_RELEASE = bool(COMMIT_TAG) or IS_MAIN
TAG = COMMIT_TAG or ("latest" if IS_MAIN else REF_NAME)
PREFIX = os.environ.get("RELEASE_BRANCH_PREFIX", "")
BRANCH = PREFIX + TAG
BUILDS = os.environ.get("BUILDS_REPO", "https://git.testcord.dev/testcord-devs/testcord-builds.git")
BUILDS_WEB = BUILDS[:-4] if BUILDS.endswith(".git") else BUILDS
PAT = os.environ.get("TESTCORD_RELEASE_TOKEN")
JOB = os.environ.get("CI_JOB_TOKEN", "")
AUTH_HEADER = {"PRIVATE-TOKEN": PAT} if PAT else {"JOB-TOKEN": JOB}


def git(*args, cwd):
    result = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    for output in (result.stdout, result.stderr):
        if output:
            for secret in (PAT, JOB):
                if secret:
                    output = output.replace(secret, "[REDACTED]")
            print(output, end="")
    if result.returncode:
        raise subprocess.CalledProcessError(result.returncode, ["git", args[0]])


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


def prepare_rolling_tag():
    code, body = api("GET", f"/repository/tags/{TAG}")
    if code == 200:
        if json.loads(body).get("commit", {}).get("id") == SHA:
            return
    elif code != 404:
        sys.exit(f"cannot inspect rolling tag {TAG}: HTTP {code}; existing release preserved")

    if not PAT:
        # Job tokens can manage releases but cannot create/delete tags through
        # the tags API. Use the explicitly enabled repository-push permission
        # instead, keeping the existing release until the new tag is verified.
        repository = os.environ.get("CI_REPOSITORY_URL")
        if not repository or not JOB:
            sys.exit(f"cannot move rolling tag {TAG}: missing job repository credentials; existing release preserved")
        try:
            git("push", "--force", repository, f"{SHA}:refs/tags/{TAG}", cwd=pathlib.Path.cwd())
        except subprocess.CalledProcessError:
            sys.exit(f"cannot move rolling tag {TAG}: job-token Git push failed; existing release preserved")
        code, body = api("GET", f"/repository/tags/{TAG}")
        if code != 200 or json.loads(body).get("commit", {}).get("id") != SHA:
            sys.exit(f"cannot verify rolling tag {TAG} at {SHA}: HTTP {code}; existing release preserved")
        return

    if code == 200:
        code, _ = api("DELETE", f"/repository/tags/{TAG}")
        if code not in (200, 204):
            sys.exit(f"cannot move rolling tag {TAG}: HTTP {code}; existing release preserved")
    code, body = api("POST", "/repository/tags", {"tag_name": TAG, "ref": SHA})
    if code not in (200, 201) or json.loads(body).get("commit", {}).get("id") != SHA:
        sys.exit(f"cannot create rolling tag {TAG} at {SHA}: HTTP {code}; existing release preserved")


def main():
    if COMMIT_TAG:
        code, body = api("GET", f"/releases/{TAG}")
        if code == 200:
            existing = json.loads(body)
            if existing.get("commit", {}).get("id") != SHA:
                sys.exit(f"refusing to replace existing release {TAG} from another commit")
            print(f"Release {TAG} already exists for {SHA}; keeping its immutable binaries")
            return
        if code != 404:
            sys.exit(f"cannot check existing release {TAG}: HTTP {code}")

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
    auth_url = re.sub(r"^(https?://)", rf"\1{user}:{secret}@", BUILDS, count=1)
    # No clone: each release/branch build is a fresh orphan branch, so pulling
    # the whole builds history just adds a large, flaky download before push.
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
    (work / "BUILD_INFO.txt").write_text(
        f"Build {SHA}\nsource: {os.environ.get('CI_PROJECT_URL')}/-/commit/{SHA}\nbranch: {REF_NAME}\n"
    )
    git("add", "-A", cwd=work)
    git("commit", "-m", f"Build {BRANCH} {SHA[:9]}", cwd=work)

    target_branches = [BRANCH]
    if IS_MAIN and not PREFIX and "main" not in target_branches:
        target_branches.append("main")
    refspecs = [f"HEAD:refs/heads/{b}" for b in target_branches]

    # the host sits behind Cloudflare and intermittently answers 502/522
    for attempt in range(4):
        try:
            force = [] if COMMIT_TAG else ["--force"]
            git("push", *force, "origin", *refspecs, cwd=work)
            break
        except subprocess.CalledProcessError:
            if attempt == 3:
                raise
            time.sleep(10)

    if not IS_RELEASE:
        print(f"Published branch {BRANCH} with {len(artifacts)} assets on {BUILDS_WEB}/-/tree/{BRANCH}")
        return

    # A rolling branch URL can remain cached after publication. Download links
    # must identify this exact binaries snapshot, not yesterday's `latest`.
    builds_sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=work, text=True).strip()
    raw = f"{BUILDS_WEB}/-/raw/{builds_sha}/"
    links = [{"name": name, "url": raw + name, "direct_asset_url": raw + name, "link_type": "other"}
             for _, name in artifacts]
    notes = ""
    if notes_file := os.environ.get("RELEASE_NOTES_FILE"):
        notes = pathlib.Path(notes_file).read_text().strip() + "\n\n"
    payload = {
        "tag_name": TAG,
        "name": f"{os.environ.get('CI_PROJECT_TITLE', 'Testcord')} {TAG} {SHA[:9]}",
        "description": notes + f"Automated build of {SHA}\nAssets: {BUILDS_WEB}/-/tree/{BRANCH}",
        "assets": {"links": links},
    }
    if not COMMIT_TAG:
        # Verify tag-management permissions before removing the current
        # release. A limited job token must not leave `latest` missing.
        prepare_rolling_tag()
    code, body = api("GET", f"/releases/{TAG}")
    if code == 200:
        if COMMIT_TAG:
            if json.loads(body).get("commit", {}).get("id") != SHA:
                sys.exit(f"refusing to replace existing release {TAG} from another commit")
            print(f"Release {TAG} was already published; keeping its immutable binaries")
            return
        # GitLab caches the original release commit even when its Git tag is
        # moved. Recreate the rolling release so both hashes agree.
        code, _ = api("DELETE", f"/releases/{TAG}")
        if code not in (200, 204):
            sys.exit(f"cannot replace rolling release {TAG}: HTTP {code}")
    elif code != 404:
        sys.exit(f"cannot inspect release {TAG}: HTTP {code}")
    payload["ref"] = SHA
    code, out = api("POST", "/releases", payload)
    if code not in (200, 201):
        sys.exit(f"release failed: {code} {out[:400]!r}")
    print(f"Published {TAG} with {len(links)} assets on {BUILDS_WEB}/-/tree/{BRANCH}")


if __name__ == "__main__":
    main()
