# DropLAN Docs

This folder contains living documentation for the DropLAN project. These files are the **canonical, up-to-date** references:

| File                                             | Contents                                                                             |
| ------------------------------------------------ | ------------------------------------------------------------------------------------ |
| [PRODUCT_PRINCIPLES.md](./PRODUCT_PRINCIPLES.md) | Product definition, UI vocabulary, and "will not build" list                         |
| [PROJECT_OVERVIEW.md](./PROJECT_OVERVIEW.md)     | What DropLAN is, tech stack, non-goals                                               |
| [ARCHITECTURE.md](./ARCHITECTURE.md)             | Package layout, runtime modes, communication layers                                  |
| [DECISIONS.md](./DECISIONS.md)                   | Why key decisions were made (and what was rejected)                                  |
| [SETUP.md](./SETUP.md)                           | Prerequisites (`Node >=22`), `.nvmrc`, root scripts, CI & macOS packaging            |
| [API.md](./API.md)                               | All HTTP endpoints + Socket.IO events                                                |
| [FOLDER_STRUCTURE.md](./FOLDER_STRUCTURE.md)     | Full annotated directory tree                                                        |
| [STATE_MANAGEMENT.md](./STATE_MANAGEMENT.md)     | React state, Zustand stores, server stores, IPC contract                             |
| [SECURITY.md](./SECURITY.md)                     | Auth model, threat model, what is/isn't protected                                    |
| [ANDROID_PROTOCOL.md](./ANDROID_PROTOCOL.md)     | Pinned HTTPS `:3443` listener, SPKI pinning, `droplan://pair` & credential isolation |
| [AUDIT.md](./AUDIT.md)                           | Security/performance audit (`F-01`..`F-11` Fixed), Electron 45 benchmarks & Re-audit |
| [DEBUGGING.md](./DEBUGGING.md)                   | Common issues + curl commands                                                        |
| [KNOWN_ISSUES.md](./KNOWN_ISSUES.md)             | Active bugs, parked issues, fixed issues                                             |
| [TODO.md](./TODO.md)                             | Prioritised feature backlog                                                          |
| [SEND_TO_PHONE.md](./SEND_TO_PHONE.md)           | Strategy & architecture for Mac → Phone file push                                    |
| [CHANGELOG.md](./CHANGELOG.md)                   | Notable changes by version                                                           |

---

## Documentation Policy

Documentation is part of the implementation — not an afterthought.

**Every significant change must include:**

- Updates to the relevant doc(s) above (architecture change → `ARCHITECTURE.md`, new endpoint → `API.md`, etc.)
- An entry in `CHANGELOG.md` under the current version
- An update to `TODO.md` if work is added or completed
- An update to `DECISIONS.md` if the reasoning behind a decision changes
- Removal of any documentation that is no longer accurate — stale docs are worse than no docs
