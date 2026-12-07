# Security Policy

## Supported Versions

Security fixes are applied to the latest released minor version of **Skill Doctor**:

| Version | Supported |
| :--- | :---: |
| `1.1.0` (latest) | ✅ |

## Security Posture

- **Read-only static analysis:** Skill Doctor inspects local skills, instruction files, and session logs without modifying or deleting files.
- **Local-first & zero telemetry:** No transcripts, prompts, or local file paths ever leave your machine.
- **Security hygiene rules:** Flags unsafe shell recommendations, hardcoded secrets, and risky prompt patterns in installed skill definitions.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately via GitHub Security Advisories:

- https://github.com/oguzhan-yildirim/skill-doctor/security/advisories/new

Please include:
- A clear description of the vulnerability and potential impact.
- Minimal reproduction steps or a proof-of-concept fixture.
- Your Node.js version and host client (Claude Code, Antigravity, Cursor, Codex, or CLI).

You can expect an acknowledgement within **72 hours** and a coordinated fix + advisory once verified.
