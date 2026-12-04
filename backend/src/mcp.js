// Vinxa as an MCP server: any MCP client (Claude Code, Claude Desktop, Claude API's MCP connector…) can read
// your meetings and push picked notes or pending-task nudges to Slack / Discord.
// Endpoint: POST /mcp (Streamable HTTP, stateless). Auth: the same "Authorization: Bearer <token>" the app uses,
// so an agent only ever sees the meetings of the account whose token it holds.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import * as store from './store.js';
import { getConfig, send, quickDraft, reminderMessage, TARGETS } from './integrations.js';

const text = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] });
const fail = (msg) => ({ content: [{ type: 'text', text: msg }], isError: true });
const targetEnum = z.enum(Object.keys(TARGETS));

function buildServer(user, linkFor) {
  const server = new McpServer({ name: 'vinxa', version: '1.0.0' });
  const mine = async () => (await store.listSessions()).filter((s) => s.ownerId === user.id);
  const getMine = async (id) => { const s = await store.getSession(id); return s && s.ownerId === user.id ? s : null; };

  server.registerTool('list_meetings', {
    title: 'List meetings',
    description: 'The signed-in user\'s recorded meetings, newest first, with id, title, date, one-line summary and open task count.',
    inputSchema: { limit: z.number().int().min(1).max(50).default(10).describe('How many meetings to return') },
    annotations: { readOnlyHint: true },
  }, async ({ limit }) => text((await mine()).slice(0, limit).map((s) => ({
    id: s.id, title: s.notes?.title || s.title, recordedAt: s.createdAt, minutes: Math.round((s.durationMs || 0) / 60000),
    status: s.status, tldr: s.notes?.tldr || '', openTasks: (s.notes?.actionItems || []).filter((a) => !a.done).length,
  }))));

  server.registerTool('get_meeting', {
    title: 'Get meeting notes',
    description: 'Full notes of one meeting: summary, key points (with index), decisions (with index), action items (with id). Set include_transcript to also get transcript lines with their ids.',
    inputSchema: { meeting_id: z.string(), include_transcript: z.boolean().default(false) },
    annotations: { readOnlyHint: true },
  }, async ({ meeting_id, include_transcript }) => {
    const s = await getMine(meeting_id);
    if (!s) return fail('No meeting with that id');
    const n = s.notes || {};
    const name = (id) => (s.speakers || []).find((x) => x.id === id)?.name || id;
    return text({
      id: s.id, title: n.title || s.title, recordedAt: s.createdAt, link: linkFor(s.id), tldr: n.tldr,
      keyPoints: (n.keyPoints || []).map((t, i) => ({ index: i, text: t })),
      decisions: (n.decisions || []).map((d, i) => ({ index: i, ...d })),
      actionItems: n.actionItems || [],
      openQuestions: n.openQuestions || [],
      ...(include_transcript ? { transcript: (s.transcript?.length ? s.transcript : s.liveTranscript || []).map((g) => ({ id: g.id, at: Math.round(g.start), speaker: name(g.speaker), text: g.text })) } : {}),
    });
  });

  server.registerTool('list_pending_tasks', {
    title: 'List pending tasks',
    description: 'Every unfinished action item across the user\'s meetings, optionally only for one owner.',
    inputSchema: { owner: z.string().optional().describe('Only tasks whose owner contains this name') },
    annotations: { readOnlyHint: true },
  }, async ({ owner }) => text((await mine()).flatMap((s) => (s.notes?.actionItems || [])
    .filter((a) => !a.done && (!owner || (a.owner || '').toLowerCase().includes(owner.toLowerCase())))
    .map((a) => ({ ...a, meetingId: s.id, meeting: s.notes?.title || s.title })))));

  server.registerTool('send_to_team', {
    title: 'Send a team update to Slack / Discord / webhook',
    description: 'Post a short update about a meeting to the connected Slack, Discord and/or custom webhook. Write `text` yourself with only the important points (Slack style: *bold*, "• " bullets); if left out, a short summary of the notes is used. Open action items are listed underneath and their owners are @mentioned so they get notified.',
    inputSchema: {
      meeting_id: z.string(),
      text: z.string().max(6000).optional().describe('The update to post. Leave out tasks: they are listed separately.'),
      targets: z.array(targetEnum).optional().describe('Default: every connected app'),
      notify_assignees: z.boolean().default(true).describe('List open action items and @mention their owners'),
      action_ids: z.array(z.string()).optional().describe('Only these action items (default: all open ones)'),
    },
    annotations: { openWorldHint: true },
  }, async (a) => {
    const s = await getMine(a.meeting_id);
    if (!s) return fail('No meeting with that id');
    const items = (s.notes?.actionItems || []).filter((x) => (a.action_ids?.length ? a.action_ids.includes(x.id) : !x.done));
    const msg = {
      kind: 'meeting_update', title: s.notes?.title || s.title, meetingId: s.id, link: linkFor(s.id),
      body: (a.text || quickDraft(s)).trim(),
      assignments: a.notify_assignees ? items.map(({ owner, task, due, priority }) => ({ owner, task, due, priority })) : [],
    };
    try {
      const r = await send(await getConfig(user.id), a.targets, msg);
      await store.updateSession(s.id, (x) => { (x.pushes ||= []).push({ at: new Date().toISOString(), via: 'mcp', sent: r.sent, mentioned: r.mentioned }); });
      return r.sent.length ? text(r) : fail(`Nothing was delivered: ${r.failed.map((f) => `${f.target}: ${f.error}`).join('; ')}`);
    } catch (e) { return fail(e.message); }
  });

  server.registerTool('remind_pending_tasks', {
    title: 'Remind people about their pending tasks',
    description: 'Post a nudge listing unfinished action items to Slack / Discord / webhook, @mentioning each owner.',
    inputSchema: {
      targets: z.array(targetEnum).optional(),
      meeting_id: z.string().optional().describe('Only this meeting\'s tasks'),
      owner: z.string().optional().describe('Only this person\'s tasks'),
    },
    annotations: { openWorldHint: true },
  }, async ({ targets, meeting_id, owner }) => {
    const list = meeting_id ? [await getMine(meeting_id)].filter(Boolean) : await mine();
    const msg = reminderMessage(list, linkFor, owner);
    if (!msg) return text('No pending tasks – nothing to remind.');
    try { return text(await send(await getConfig(user.id), targets, msg)); } catch (e) { return fail(e.message); }
  });

  return server;
}

/** Express handler for POST /mcp. userFromRequest resolves the bearer token. */
export function mcpHandler({ userFromRequest, linkFor }) {
  return async (req, res) => {
    const user = await userFromRequest(req).catch(() => null);
    if (!user) return res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Send "Authorization: Bearer <your Vinxa token>"' }, id: null });
    const server = buildServer(user, (id) => linkFor(req, id));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };
}
