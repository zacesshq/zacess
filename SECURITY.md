# Security Policy

Zacess keeps people's documents, notes, recordings and reading profiles on their own devices. A flaw that exposes that material or lets a document run code is treated as urgent.

## Scope

In scope:

- A document, web page or file that runs code or reads data it should not when Zacess opens it, including through PDF, Word, HTML, image or audio import
- Cross-site scripting or unsafe link handling in the browser version or the exports
- The browser version sending a document, a reading profile or anything typed to another origin
- The microphone starting without the person asking or a recording leaving the device
- Data in the local library exposed to another user or app on the same device beyond what the operating system allows
- Secrets or personal data exposed by default configuration or logs

## Out of scope

- Attacks that need full control of the device or the person's account on it
- Vulnerabilities in third-party dependencies with no demonstrated impact on Zacess (report those upstream)

## Supported versions

Zacess is pre-release. Only the latest commit on `main` receives security fixes.

## Reporting a vulnerability

> [!IMPORTANT]
> Report privately, never in a public issue or discussion. Use [GitHub private vulnerability reporting](https://github.com/zacesshq/zacess/security/advisories/new) or email [security@zacess.com](mailto:security@zacess.com) with details and reproduction steps. Expect an acknowledgement within a few days.

## Saved documents and recordings

We store readable copies and lecture recordings only when requested in the current browser profile.
A shared profile can expose them. Clearing site data removes the library and the recordings.
Exported backups and recordings are unencrypted and can include source addresses. Keep them
private. Report a restore that runs content or changes unrelated entries.
