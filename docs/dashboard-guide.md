# Dashboard Visual Guide (`hookguard ui`)

Launch the local HookGuard control center at `http://127.0.0.1:4317`:

```bash
hookguard ui
```

The dashboard connects over **Server-Sent Events (`/api/stream`)** with a zero-CPU idle disk fingerprint check — updating in real time whenever an agent runs a tool call, hits a guardrail, or crosses a budget/context threshold.

---

## 1. Overview Tab & 1-Click Recovery Controls

![HookGuard Overview Control Center](./images/overview.png)

The **Overview** tab gives you an instant operational snapshot across all active coding agents:

- **KPI Summary Cards:**
  - **Tool Calls Inspected:** Total pre-tool evaluations and active session count.
  - **Blocked Actions:** Calls stopped before execution, plus total warnings issued.
  - **Loop Alerts:** Consecutive failing retries and file-thrashing loops caught.
  - **Today & Total Spend:** Exact or estimated USD spend with a live daily cap (`daily_limit_usd`) progress bar.
- **Session Budget & Call Quotas:** Visual progress bars (with an 80% warning marker) for recent sessions. Sessions approaching or hitting a cap expose inline **`+100c`** and **`+$5`** buttons, while heavy-context chats display an **`⚡ Needs /compact`** badge.
- **Recent Blocked Actions (1-Click Unblocking):**
  - **`Allow Once (5m)`:** Grants a temporary, single-use hash-matched lease so the agent's next retry succeeds without editing `hookguard.yaml`.
  - **`+100 Calls` / `+$5 Budget`:** Appears automatically when an action was blocked by `max-calls-per-session` or a USD budget limit.
- **Active Allow-Once Leases Strip:** Displays a live per-second countdown timer for every active lease with an instant **`Revoke`** button.
- **Projects & Parallel Lanes:** Rolls up parallel agent sessions/worktrees by repository. Click any project row to jump directly to its filtered sessions.

---

## 2. Switching `ENFORCE ↔ AUDIT` Mode

In the bottom-left sidebar footer (and inside the **Rules (YAML)** tab), click the **`ENFORCE`** / **`AUDIT`** badge to switch modes live:

| Mode | Badge Color | Runtime Behavior |
| :--- | :--- | :--- |
| **`ENFORCE`** | Green | Actively blocks `block` matches (`deny`), prompts human approval on `warn` matches (`ask` / `force_ask`), and enforces loop/budget caps. |
| **`AUDIT`** | Amber | Shadow mode — records every rule match, DLP alert, loop trigger, and cost metric to SQLite while returning `allow` to the agent. |

---

## 3. Sessions Tab & Active Context (`/compact`) Indicators

![Sessions Table with Active Context and Compact Badges](./images/sessions-and-context.png)

The **Sessions** tab provides server-side search (by session title, ID, model, or workspace — including official Antigravity sidebar conversation titles) and filters by **Project**, **Agent**, and **Status**:

- **Active Context Column (`168K ctx`):** Displays the instantaneous context window size of the session's latest model turn.
- **`⚡ Needs /compact` Badge:**
  - **Amber (`>= warn_tokens`, default `140K`):** Context is getting heavy; running `/compact` in your chat will noticeably speed up replies.
  - **Red (`>= critical_tokens`, default `200K`):** Context window is critically large.
- **`Compacted ×N` Badge:** Confirms how many times HookGuard detected a `/compact` checkpoint (`CHECKPOINT` / `compact_boundary` / `>45%` context drop) and automatically reset the warning state.
- **Quick Actions (`+100c`, `+$5`, `Inspect`):** Extend quotas inline or open the full **Session Inspector** drawer.

---

## 4. Session Inspector Drawer (`SessionDrawer`)

![Session Inspector Slide-Over Drawer](./images/session-drawer.png)

Click any session row (or session link in an alert) to slide open the **Session Inspector**:

1. **Quota & Context Cards:** Side-by-side meters for **Budget (`exact` vs `est`)**, **Tool Calls** (including `(+N)` extra calls), and **Active Context** + cumulative input/output/cached token volume.
2. **Inline & Custom Extensions:** Use `+100 Calls`, `+$5`, or type custom `+Calls` and `+$USD` amounts and click **Apply**.
3. **Audit Report Export (`MD` / `JSON`):** Download a self-contained Markdown or JSON audit trail of the session's metrics, alerts, and tool timeline for PRs or incident reviews.
4. **Searchable Event Timeline:** Filter every recorded tool call by `ALL`, `BLOCK`, `WARN`, or `ALLOW`, grant **`Allow Once (5m)`** on blocked items, or click **`+ Block Rule`** on any allowed command/file/MCP call to append a permanent block rule to `hookguard.yaml`.

---

## 5. Alerts & Loop Detection Tab

![Alerts and Loop Detection Tab](./images/alerts-and-loops.png)

- **Dynamic Non-Zero Type Chips:** Filter instantly across active alert categories (`compact_recommended`, `loop_detected`, `secret_dlp`, `prompt_injection`, `security_block`, `turn_limit_exceeded`, `budget_warn`, `token_misuse`).
- **Context-Aware Actions:** Turn-cap alerts render `+100c`, budget alerts render `+$5`, and security/DLP/jail blocks render `Allow 5m` directly in the table row.

---

## 6. Interactive Quick Guide (`? Guide`)

![Interactive Quick Guide Drawer](./images/quick-guide-drawer.png)

Click **`? Guide`** in the top-right header (or bottom-left sidebar), or press **`?`** anywhere on your keyboard when not focused in a text input, to open the searchable **Interactive Quick Guide**. Filter topics by category, copy ready-to-run CLI snippets, and jump straight to the relevant dashboard tab.
