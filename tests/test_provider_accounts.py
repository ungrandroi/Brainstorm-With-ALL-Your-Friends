import contextlib
import io
import os
import subprocess
import unittest
from unittest.mock import patch

from scripts import check_provider_accounts as accounts


class ProviderAccountsTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {}, clear=True))
        self.enterContext(patch.object(accounts.shutil, "which", return_value="codex"))
        self.run_cli = self.enterContext(patch.object(accounts.subprocess, "run"))

    def test_missing_access(self):
        self.run_cli.return_value = subprocess.CompletedProcess([], 1, b"", b"Not logged in")
        self.assertEqual(accounts.codex().state, "required")
        self.assertEqual(self.run_cli.call_args.args[0], ["codex", "login", "status"])

    def test_explicit_login_rechecks_status(self):
        self.run_cli.side_effect = [
            subprocess.CompletedProcess([], 0),
            subprocess.CompletedProcess([], 0, b"", b"Logged in using ChatGPT"),
        ]
        self.assertEqual(accounts.codex(login=True).state, "local")
        self.assertEqual(self.run_cli.call_args_list[0].args[0], ["codex", "login"])
        self.assertEqual(self.run_cli.call_args_list[1].args[0], ["codex", "login", "status"])

    def test_cancel_no_fallback(self):
        self.run_cli.return_value = subprocess.CompletedProcess([], 1)
        self.assertEqual(accounts.codex(login=True).state, "incomplete")
        self.assertEqual(self.run_cli.call_count, 1)

    def test_gemini_login_rechecks_without_credentials_or_identity_in_output(self):
        os.environ.update(GEMINI_API_KEY="secret", GOOGLE_API_KEY="secret", CODEX_HOME="private")
        self.run_cli.side_effect = [
            subprocess.CompletedProcess([], 0, b"private sign-in URL"),
            subprocess.CompletedProcess([], 0, b"Signed in as private@example.com", b""),
        ]
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(accounts.main(["gemini", "--login"]), 0)
        self.assertIn("gemini [local]", out.getvalue())
        self.assertNotIn("private", out.getvalue())
        first, check = self.run_cli.call_args_list
        self.assertEqual(first.args[0][1:], ["login"])
        self.assertEqual(check.args[0][1:], ["login", "--status"])
        for call in (first, check):
            self.assertTrue(call.kwargs["capture_output"])
            self.assertEqual(call.kwargs["env"], {})

    def test_gemini_status_never_opens_login(self):
        self.run_cli.return_value = subprocess.CompletedProcess([], 1, b"", b"not signed in")
        self.assertEqual(accounts.gemini().state, "required")
        self.assertEqual(self.run_cli.call_count, 1)
        self.assertEqual(self.run_cli.call_args.args[0][1:], ["login", "--status"])
        self.run_cli.return_value = subprocess.CompletedProcess([], 1, b"", b"network error")
        self.assertEqual(accounts.gemini().state, "unknown")
        self.run_cli.side_effect = subprocess.TimeoutExpired("agy", 20)
        self.assertEqual(accounts.gemini().state, "unknown")

    def test_no_secret_forwarded_or_printed(self):
        os.environ["ANTHROPIC_API_KEY"] = "private-sample"
        self.run_cli.return_value = subprocess.CompletedProcess(
            [], 0, b"", b"Logged in using an API key: private-fragment"
        )
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(accounts.main(["codex"]), 0)
        self.assertIn("codex [local]", out.getvalue())
        self.assertNotIn("private", out.getvalue())
        self.assertNotIn("ANTHROPIC_API_KEY", self.run_cli.call_args.kwargs["env"])

    def test_timeout_is_inconclusive(self):
        os.environ["ANTHROPIC_API_KEY"] = "sample"
        self.run_cli.side_effect = subprocess.TimeoutExpired("codex", 1)
        self.assertEqual(accounts.codex().state, "unknown")


if __name__ == "__main__":
    unittest.main()
