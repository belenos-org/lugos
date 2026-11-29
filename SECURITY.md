# Security policy

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Report it privately through GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. Only the maintainer can read the report.

Please include:

- the affected package and version (or commit);
- what an attacker can do, and under which conditions;
- the smallest reproduction you have.

Never send API keys, tokens, credentials or personal data in a report. Use placeholders.

## Supported versions

lugos is pre-alpha and no version is published yet. Until `1.0`, fixes land on `main` and in the next release only.

## Scope

In scope:

- the code in this repository;
- its published packages;
- its handling of untrusted content (retrieved documents, tool results and user input).

Out of scope:

- vulnerabilities of the model providers or services that an application connects through its adapters;
- issues of third-party dependencies, unless lugos uses them unsafely. Report those to their maintainers.
