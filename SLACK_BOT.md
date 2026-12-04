# Vinxa in Slack: setup

Vinxa connects to Slack in two ways:

| | What it does | Needs a public URL? |
|---|---|---|
| **Send to team** (webhooks) | Posts an edited, important-only update from the app to Slack, Discord or any webhook, and @mentions task owners. Can also send daily pending-task reminders. | No |
| **Vinxa agent** (bot) | Ask from Slack with `/vinxa`, an @mention or a DM. It answers with transcripts, decisions, tasks and compliance results. | Yes (Slack must reach your server) |

---

## 1. Send to team (2 minutes)

1. In Slack, go to **Apps → Incoming Webhooks → Add to Slack**. Pick a channel and copy the **Webhook URL**.
2. In the Vinxa app, go to **Me → Settings → Connected apps → Slack**. Paste the URL, tap **Save**, then tap **Test**.
3. Optional: under **Team**, add each person with their Slack member ID. Find it in Slack under profile → ⋮ → *Copy member ID*. Their tasks will then @mention them.
4. Open a meeting, then **Share → Send to team**. Edit the AI draft, or tell the AI to change it ("shorter"). Pick who gets notified, then tap **Send**.

Discord works the same way: **Channel → Edit → Integrations → Webhooks → Copy URL**. For **Webhook**, use any https URL (Zapier, Make, n8n, Google Chat, Teams workflows). Vinxa sends JSON with `text`, `assignments` (including emails) and `link`.

---

## 2. Vinxa agent bot (10 minutes)

### a) Give your server a public https URL

For a demo, run a free tunnel from your Mac:

```bash
brew install cloudflared
cloudflared tunnel --url http://localhost:4000
# → prints https://something-random.trycloudflare.com
```

Put that URL in `backend/.env` as `PUBLIC_BASE_URL=https://something-random.trycloudflare.com`. The share links and the bot will both use it.

### b) Create the Slack app from the manifest

1. Open `https://YOUR-PUBLIC-URL/slack/manifest` in a browser and copy the JSON. Your URL is already filled in.
2. Go to **api.slack.com/apps → Create New App → From an app manifest**, pick your workspace and paste the JSON.
3. **Install to Workspace**.
4. Copy two values into `backend/.env`:
   ```
   SLACK_BOT_TOKEN=xoxb-…        # OAuth & Permissions → Bot User OAuth Token
   SLACK_SIGNING_SECRET=…        # Basic Information → Signing Secret
   ```
5. Restart the backend (`npm start`). It prints `Slack agent → /slack/events + /slack/commands`.
6. In Slack: **Event Subscriptions** should show the request URL as *Verified*. If it doesn't, click **Retry**.

### c) Link your Vinxa account (each person, once)

In the app: **Me → Settings → Connected apps → Vinxa agent in Slack → Get connect code**. Then type in Slack:

```
/vinxa connect K7Q2MX
```

### d) Try it

```
/vinxa what did we decide in the last meeting?
/vinxa transcript of the Acme call
/vinxa pending tasks for Priya
/vinxa was the last insurance call compliant? show the proof
```

You can also `@Vinxa …` in a channel (invite it first with `/invite @Vinxa`), or DM it.

**Security:** every Slack request is checked with the signing secret. Each Slack user sees only the meetings of the Vinxa account they linked. Connect codes expire after 15 minutes and work once.

---

## 3. Announcements with tracking

Open a meeting, then **Share → Announce to team**:

1. The AI writes only the important points. You can start from a template (**All-hands summary, Policy update, Client call brief, Daily standup**), edit it by hand, or chat with the AI to change it.
2. Under **Post to**, tick Slack channels (posted by the Vinxa bot) and/or connected apps (Slack, Discord, Teams, email, webhook). Tap the language pill on any channel to post a translated copy there.
3. Set the options:
   - **Ask people to confirm:** adds a ✅ *Got it* button.
   - **Nudge after:** sends a DM to everyone who hasn't confirmed after that long.
   - **Send:** now, or at a later time.
   - **Approval:** an approver gets Approve / Reject buttons in Slack before anything is posted.
4. Tap **Post**. The **Announcements** screen then shows, live:
   - **Confirmed:** "14 / 20", who has and who hasn't, and a **Nudge** button
   - **Opens:** how many times the full notes were opened from the link
   - **Tasks done:** owners tap *Mark done* in Slack, and the task is ticked in Vinxa
   - **Questions:** replies in the Slack thread are answered from the meeting

Confirmations, task buttons, thread answers and nudges need the Vinxa bot (section 2). The bot asks for these scopes: `channels:read`, `groups:read`, `channels:history`, `groups:history`, `users:read`, `chat:write.public`, plus Interactivity. If you created the app before this feature, re-copy the manifest and reinstall the app.

**Weekly digest:** go to **Connected apps → Weekly digest**, pick a day and time, and optionally a Slack channel.
**Email:** add `SMTP_URL` and `EMAIL_FROM` to `backend/.env`. For Gmail, create an app password and use `smtps://you%40gmail.com:APP_PASSWORD@smtp.gmail.com:465`.
**Teams:** in a channel, open **Workflows** → *Post to a channel when a webhook request is received*, then paste the URL in Connected apps → Teams.

---

## 4. MCP (for Claude and other AI agents)

The server also exposes the same abilities as MCP tools at `POST /mcp`:
`list_meetings`, `get_meeting`, `list_pending_tasks`, `send_to_team`, `remind_pending_tasks`.

```bash
claude mcp add --transport http vinxa http://localhost:4000/mcp --header "Authorization: Bearer <your token>"
```

The app shows this command with your token under **Connected apps → Use Vinxa from Claude (MCP)**.
