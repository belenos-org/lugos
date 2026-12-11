# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""An `HttpRequest`'s repr keeps credentials out: secret header values and the URL's key parts."""

from lugos.core import HttpRequest
from lugos.testing import OfflineTestCase

PLANTED = "sk-PLANTED0123456789abcdef"


class HttpRequestReprTest(OfflineTestCase):
    """The repr of requests that carry a planted key."""

    def test_secret_header_values_are_redacted(self) -> None:
        """The value of a header naming authorization, api-key, auth-token or cookie is hidden."""
        request = HttpRequest(
            url="https://api.example.invalid/v1/chat/completions",
            method="POST",
            headers={
                "Authorization": f"Bearer {PLANTED}",
                "x-api-key": PLANTED,
                "X-Auth-Token": PLANTED,
                "cookie": f"session={PLANTED}",
                "content-type": "application/json",
            },
            body=b"{}",
        )

        printed = repr(request)

        self.assertNotIn("PLANTED", printed)
        self.assertEqual(
            printed,
            "HttpRequest(url='https://api.example.invalid/v1/chat/completions', method='POST', "
            "headers={'Authorization': '[REDACTED]', 'x-api-key': '[REDACTED]', "
            "'X-Auth-Token': '[REDACTED]', 'cookie': '[REDACTED]', "
            "'content-type': 'application/json'}, body=b'{}')",
        )

    def test_url_userinfo_and_key_parameters_are_redacted(self) -> None:
        """The URL's userinfo and its key parameters' values are hidden, other parts kept."""
        request = HttpRequest(
            url=(
                f"https://user:{PLANTED}@api.example.invalid/v1/models?KEY={PLANTED}&model=m"
                f"&api-key={PLANTED}&access_token={PLANTED}&token={PLANTED}&api_key={PLANTED}#frag"
            ),
        )

        printed = repr(request)

        self.assertNotIn("PLANTED", printed)
        self.assertIn(
            "url='https://[REDACTED]@api.example.invalid/v1/models?KEY=[REDACTED]&model=m"
            "&api-key=[REDACTED]&access_token=[REDACTED]&token=[REDACTED]&api_key=[REDACTED]#frag'",
            printed,
        )
        plain = HttpRequest(url="https://api.example.invalid/v1?monkey=1&tokens=2")
        self.assertIn("url='https://api.example.invalid/v1?monkey=1&tokens=2'", repr(plain))

    def test_the_request_itself_is_unchanged(self) -> None:
        """Only the repr hides credentials: the fields keep what the caller gave."""
        url = f"https://api.example.invalid/?key={PLANTED}"
        request = HttpRequest(url=url, headers={"api-key": PLANTED})

        self.assertEqual(request.url, url)
        self.assertEqual(request.headers["api-key"], PLANTED)
