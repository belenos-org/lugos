# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A base URL holding credentials is refused (promise-py-01).

The reference's Fetch refuses a URL with userinfo; the standard-library transport would drop it on
the wire and a cassette would record it, so `http_provider` refuses it when it is built.
"""

from lugos.core import LugosConfigError
from lugos.provider_http import http_provider
from lugos.testing import OfflineTestCase


class BaseUrlCredentialsTest(OfflineTestCase):
    """A base URL with userinfo."""

    def test_userinfo_refused(self) -> None:
        """Given a base URL with a user and password, or a user alone, when the provider is built,
        then it throws LugosConfigError, and the message does not hold the credentials
        """
        for base_url in (
            "https://alice:hunter2-pass@inference.example.invalid/v1",
            "https://alice@inference.example.invalid/v1?api-version=1",
            "https://:hunter2-pass@inference.example.invalid",
        ):
            with self.subTest(base_url=base_url), self.assertRaises(LugosConfigError) as caught:
                http_provider(base_url=base_url)
            self.assertNotIn("hunter2", str(caught.exception))
            self.assertNotIn("alice", str(caught.exception))
        # An `@` after the authority is not userinfo.
        http_provider(base_url="https://inference.example.invalid/v1/@team")
