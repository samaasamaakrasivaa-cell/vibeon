"""Offline negative checks. No Docker container, database or credentials required."""
import unittest
from unittest.mock import patch

import run


def config():
    return {"Config": {"User": "1000:1000"}, "HostConfig": {
        "NetworkMode": "none", "Privileged": False, "ReadonlyRootfs": True,
        "PortBindings": {}, "PublishAllPorts": False, "CapAdd": None,
        "CapDrop": ["ALL"], "LogConfig": {"Type": "none"},
        "SecurityOpt": ["no-new-privileges"],
    }}


class Isolation(unittest.TestCase):
    def test_require_exact_offline_policy(self):
        run.check_policy(config(), "none")
        for key, value in [("NetworkMode", "bridge"), ("NetworkMode", "host"),
                           ("Privileged", True), ("ReadonlyRootfs", False),
                           ("PortBindings", {"80/tcp": [{}]}), ("PublishAllPorts", True),
                           ("CapAdd", ["NET_ADMIN"]), ("CapDrop", []),
                           ("SecurityOpt", []), ("LogConfig", {"Type": "json-file"})]:
            info = config()
            info["HostConfig"][key] = value
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                run.check_policy(info, "none")

    def test_wrong_namespace_and_root(self):
        info = config()
        network = "container:" + "a"*64
        info["HostConfig"]["NetworkMode"] = network
        run.check_policy(info, network)
        with self.assertRaises(RuntimeError):
            run.check_policy(info, "container:" + "b"*64)
        for user in ["", "root", "0:1000"]:
            info["Config"]["User"] = user
            with self.assertRaises(RuntimeError):
                run.check_policy(info, network)

    def test_cannot_start_after_policy_failure(self):
        info = config()
        info["HostConfig"]["NetworkMode"] = "bridge"
        with patch.object(run, "inspect", return_value=info), patch.object(
            run, "docker", side_effect=[b"a"*64, b""]
        ) as client, patch.object(run.sp, "run") as cleanup:
            with self.assertRaises(RuntimeError):
                with run.container("none"):
                    self.fail("unsafe container entered")
            self.assertEqual([x.args[0] for x in client.call_args_list], ["create", "ps"])
            self.assertEqual(cleanup.call_args.args[0], ["docker", "rm", "-fv", "a"*64])

    def test_symbolic_and_short_refs_fail_before_preparation(self):
        for ref in ["main", "HEAD", "--help", "abcd", "https://example.invalid"]:
            with self.subTest(ref=ref), patch.object(run, "command") as cmd, patch.object(
                run.sys, "argv", ["run.py", "verify", "--sha="+ref]
            ), self.assertRaises(RuntimeError):
                run.main()
            cmd.assert_not_called()


if __name__ == "__main__":
    unittest.main()
