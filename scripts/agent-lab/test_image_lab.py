"""Offline authorization, provenance and ownership checks."""
import unittest

import image_lab as lab

SHA = "a"*40
IMAGE = "sha256:"+"b"*64
ENV = dict(GITHUB_ACTIONS="true", RUNNER_ENVIRONMENT="github-hosted", GITHUB_SHA=SHA,
           GITHUB_REPOSITORY=lab.REPO, GITHUB_EVENT_NAME="push", GITHUB_REF="refs/heads/main",
           GITHUB_WORKFLOW="CI", GITHUB_JOB="docker", GITHUB_RUN_ID="23", GITHUB_RUN_ATTEMPT="2")
RELEASE = dict(status="released", image=IMAGE, run="23.2", sha=SHA)


def metadata():
    return {"Id": IMAGE, "Config": {"User": "app", "Env": ["APP_VERSION="+SHA],
            "Labels": {"org.opencontainers.image.revision": SHA, "io.vibeon.recipe-revision": SHA}}}


class ImageLab(unittest.TestCase):
    def test_release(self):
        self.assertEqual(lab.authorize(ENV, RELEASE), (SHA, "23.2", IMAGE))
        self.assertEqual(lab.exact(metadata(), SHA, IMAGE), IMAGE)

    def test_wrong_receipt(self):
        for change in [dict(status="already_current"), dict(status="blocked"), dict(run="23.1"),
                       dict(image="latest"), dict(sha="c"*40)]:
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                lab.authorize(ENV, RELEASE | change)

    def test_untrusted_runtime(self):
        for change in [dict(RUNNER_ENVIRONMENT="self-hosted"), dict(GITHUB_EVENT_NAME="pull_request"),
                       dict(GITHUB_REPOSITORY="fork/test"), dict(GITHUB_JOB="other"),
                       dict(SSH_KEY="present"), dict(DATABASE_URL="present"), dict(DOCKER_HOST="remote")]:
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                lab.authorize(ENV | change, RELEASE)

    def test_candidate_never_release(self):
        pr = ENV | dict(GITHUB_EVENT_NAME="pull_request", GITHUB_REF="refs/pull/683/merge")
        self.assertIsNone(lab.authorize(pr, None)[2])
        with self.assertRaises(RuntimeError):
            lab.authorize(pr, RELEASE)
        with self.assertRaises(RuntimeError):
            lab.authorize(ENV, None)

    def test_substitution(self):
        with self.assertRaises(RuntimeError):
            lab.exact(metadata(), SHA, "sha256:"+"c"*64)
        for key in ("org.opencontainers.image.revision", "io.vibeon.recipe-revision"):
            data = metadata()
            data["Config"]["Labels"][key] = "d"*40
            with self.assertRaises(RuntimeError):
                lab.exact(data, SHA, IMAGE)
        for changes in [dict(Env=["APP_VERSION=other"]), dict(User="root"), dict(Volumes={"/app": {}})]:
            data = metadata()
            data["Config"].update(changes)
            with self.assertRaises(RuntimeError):
                lab.exact(data, SHA, IMAGE)

    def test_ownership(self):
        info = {"Id": "one", "Config": {"Labels": {lab.LABEL: "owner"}}, "Image": IMAGE, "Mounts": []}
        lab.owned(info, "one", "owner", IMAGE)
        for args in [("two", "owner", IMAGE), ("one", "foreign", IMAGE), ("one", "owner", "substitute")]:
            with self.assertRaises(RuntimeError):
                lab.owned(info, *args)
        for kind in ["bind", "volume"]:
            with self.assertRaises(RuntimeError):
                lab.owned(info | {"Mounts": [{"Type": kind}]}, "one", "owner", IMAGE)


if __name__ == "__main__":
    unittest.main()
