import { sortByRules } from './notes.ts';
import type { App } from './api.ts';
import { SMS_ONBOARDING, saveReport } from './api.ts';
import { setState } from './db.ts';
import { addMessage, syncExternal, tick, upsertConversation } from './engine.ts';
import { readNewMessages } from './reader.ts';
import { now, nowIso, setClock } from './time.ts';

/** Invented conversations, sent through the same reader as real ones. Nothing here is from a real account. */
export async function seedDemo(a: App): Promise<void> {
  const { db } = a;
  if (db.get('SELECT 1 FROM messages')) return;
  const real = now();
  setState(db, 'myNames', ['Sam']); setState(db, 'whatsappChats', ['Textline onboarding', 'Dev team']);
  setState(db, 'gmail.accounts', ['sam@work.example', 'sam@clients.example']); setState(db, 'github.owners', ['sample-org']);
  const otp = db.insert('projects', { name: 'OTP Login', description: 'SMS one-time passwords for sign-in' });
  const pay = db.insert('projects', { name: 'Payments', description: 'Checkout and payouts' });
  const tf = db.insert('vendors', { name: 'Textline', aliases: 'textline.example,DLT', contact_name: 'Leo', email: 'leo@textline.example', follow_up_days: 2 });
  const pg = db.insert('vendors', { name: 'PayBridge', aliases: '', contact_name: 'Nora', email: 'nora@paybridge.example', follow_up_days: 3 });
  db.run('INSERT INTO vendor_projects VALUES(?,?),(?,?)', tf, otp, pg, pay);
  SMS_ONBOARDING.forEach(([title, keywords], position) => db.insert('milestones', { vendor_id: tf, title, keywords, position, updated_at: nowIso() }));
  for (const [name, role, vendor_id] of [['Leo', 'vendor', tf], ['Nora', 'vendor', pg], ['Omar', 'developer', null], ['Lena', 'developer', null]] as const) db.insert('people', { name, role, vendor_id });

  // [days ago, hour, sender, words]
  type Line = [number, number, string, string];
  const chats: { connector: string; account?: string; name: string; group: boolean; lines: Line[] }[] = [
    { connector: 'whatsapp', name: 'Textline onboarding', group: true, lines: [
      [8, 10, 'Leo', 'Hi Sam, please share the GST certificate and PAN card for company KYC by tomorrow.'],
      [7, 12, 'Sam', 'I have shared the GST certificate and PAN card for company KYC.'],
      [6, 11, 'Leo', 'Company KYC is approved. DLT registration has been submitted, the approval is still pending with the operator.'],
      [5, 16, 'Leo', 'I will activate the API key within 2 days.'],
      [4, 11, 'Sam', 'Leo, can you share the sender ID format we should register?'],
      [3, 10, 'Leo', 'Sender ID must be six letters. We need the OTP message template text from your side by today.'],
    ] },
    { connector: 'whatsapp', name: 'Dev team', group: true, lines: [
      [3, 15, 'Omar', "I'm blocked on OTP login, the Textline API key is not activated yet."],
      [2, 10, 'Lena', 'I will finish the refund screen by tomorrow.'],
      [1, 17, 'Lena', 'We decided to retry failed payouts three times before alerting.'],
      [0, 9, 'Omar', 'Is there a test environment for PayBridge payouts?'],
    ] },
    { connector: 'gmail', account: 'sam@clients.example', name: 'Launch checklist', group: false, lines: [
      [2, 13, 'Tom', 'Please confirm the launch date for the client portal by tomorrow.'],
      [1, 10, 'Tom', 'Who will handle support during the launch week?'],
    ] },
    { connector: 'gmail', account: 'sam@work.example', name: 'PayBridge payout webhooks', group: false, lines: [
      [6, 14, 'Sam', 'Hi Nora, please send the webhook signing documentation for payouts.'],
      [5, 9, 'Nora', 'We will send the webhook signing documentation by end of this week.'],
      [1, 11, 'Nora', 'The settlement account change needs your approval before we can proceed. Please approve it urgently.'],
    ] },
  ];
  const all = chats.flatMap((c) => c.lines.map((l) => ({ c, l, at: new Date(real.getFullYear(), real.getMonth(), real.getDate() - l[0], l[1], 5) })))
    .map((x) => ({ ...x, at: x.at > real ? new Date(real.getTime() - 5 * 3_600_000) : x.at })).sort((x, y) => x.at.getTime() - y.at.getTime());
  try {
    for (const [i, { c, l, at }] of all.entries()) {
      setClock(() => at); // Lets waiting times and follow-up dates build up as they would have.
      const conv = upsertConversation(db, { connector: c.connector, externalId: c.account ? `${c.account}:${c.name}` : c.name, name: c.name, isGroup: c.group });
      addMessage(db, conv, { externalId: `demo-${i}`, sender: l[2], isMe: l[2] === 'Sam', body: l[3], sentAt: at.toISOString() });
      await readNewMessages(db, a.ai);
    }
    const at = new Date(real.getTime() - 20 * 3_600_000); setClock(() => at);
    const conv = upsertConversation(db, { connector: 'github', externalId: 'sample-org/checkout', name: 'sample-org/checkout', isGroup: true });
    db.update('conversations', conv.id, { project_id: pay });
    const events: [string, string, string][] = [['c1', 'lena', 'Commit to main: Add refund reasons to the refund screen'], ['c2', 'omar', 'Pull request #42 is open: Verify payout webhooks']];
    let mid = 0;
    for (const [e, who, body] of events) mid = addMessage(db, conv, { externalId: e, sender: who, isMe: false, body, sentAt: at.toISOString(), processedBy: 'github' })!;
    syncExternal(db, { ref: 'github:sample-org/checkout:42', url: '', state: 'open', messageId: mid, quote: events[1][2], task: { title: 'Review checkout #42: Verify payout webhooks', kind: 'approval', status: 'Waiting for Internal Team', project_id: pay } }, 'GitHub');
  } finally { setClock(() => new Date()); }
  db.run("UPDATE milestones SET status='Waiting' WHERE title IN ('DLT registration','API activation')");
  db.run("UPDATE milestones SET status='In progress' WHERE title IN ('Sender ID','Template approval')");
  tick(db); sortByRules(db); await saveReport(a);
}
