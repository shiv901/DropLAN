# DropLAN Product Principles

## Definition

**DropLAN is a file-transfer tool that shows a timeline of transfers. It is not a messenger.**

> "A private pipe between your phone and your Mac for moving files, links and text over your own Wi-Fi."

Files are primary. Text and links are a lightweight companion. If a feature makes sense in a chat app but not in a file-transfer tool, do not build it.

---

## UI Vocabulary

Use these exact words in all phone and desktop interface copy:

| Surface / Concept | Allowed Words                                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tabs (Phone V2)   | **Transfers**, **Mac files** (never `Chat`, `Messages`, or `Send` as tab names)                                                                                          |
| Direction labels  | **From Mac**, **To Mac**                                                                                                                                                 |
| Item types        | `file`, `text`                                                                                                                                                           |
| Actions           | **Save**, **Save again**, **Save all**, **Copy**, **Open**, **Cancel**, **Retry**, **Photos**, **Files**, **Paste**, **Send**, **Refresh**, **Retry now**, **Enter PIN** |
| Transfer states   | **Uploading**, **Delivered**, **Failed**, **Waiting**, **Download started**, **Expired**, **Cancelled by Mac**                                                           |

### Forbidden UI Terms

Do **not** use these words anywhere in user-facing UI strings:

- `chat`
- `message`
- `conversation`
- `reply`
- `bubble`

> Internal route names and Socket.IO identifiers (`/api/messages`, `message:received`) remain unchanged for backward compatibility; this restriction applies strictly to user-facing UI copy.

---

## Will Not Build

The following chat/social features are explicitly out of scope:

- Typing indicators
- Read receipts
- Reactions
- Replies / threads
- Emoji pickers
- Editing or deleting individual texts
- Avatars / usernames
- Group conversations
- Unlimited or persistent history (timeline history stays session-only in memory)
- Device-to-device sharing (all transfers flow between phone and Mac only)
