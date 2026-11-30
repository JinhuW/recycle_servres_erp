// Signs a Telegram account in once and prints the session string the Facebook
// chat hub runs on, plus the ids of the groups the account is in. Paste both
// on Leads ▸ Facebook ▸ Settings ▸ Telegram, on one ERP only: a session
// connected from two places is ended by Telegram for both. Run it yourself in a terminal: it asks for the account's
// phone number, the login code Telegram sends to the app and the two-step
// verification password, and the string it prints is full access to the
// account.
//
//   cd apps/backend && node scripts/telegram-session.ts
//
// FB_CHAT_TELEGRAM_API_ID and FB_CHAT_TELEGRAM_API_HASH are read from this
// shell's environment when set, and asked for otherwise. The ERP itself reads
// neither: they go on the same Settings card.

import { createInterface } from 'node:readline/promises';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';

const rl = createInterface({ input: process.stdin, output: process.stdout });
const apiId = Number(process.env.FB_CHAT_TELEGRAM_API_ID || (await rl.question('api_id: ')));
const apiHash = process.env.FB_CHAT_TELEGRAM_API_HASH || (await rl.question('api_hash: '));
const client = new TelegramClient(new StringSession(''), apiId, apiHash.trim(), { connectionRetries: 3 });
client.setLogLevel('none' as never);
await client.start({
  phoneNumber: () => rl.question('Phone number, with country code (+1...): '),
  phoneCode: () => rl.question('Login code Telegram sent to the app: '),
  password: () => rl.question('Two-step verification password (blank if none): '),
  onError: (error) => { console.error(String(error)); },
});
const me = await client.getMe();
console.log(`\nSigned in as ${[me.firstName, me.lastName].filter(Boolean).join(' ')} (user id ${me.id}).`);
console.log('\nForum groups this account is in (the Group id on Settings is the -100... number):');
for (const dialog of await client.getDialogs({ limit: 200 })) {
  if (!dialog.isChannel && !dialog.isGroup) continue;
  const id = String(dialog.id);
  const forum = (dialog.entity as { forum?: boolean } | undefined)?.forum;
  // Only a supergroup (-100…) with Topics on can hold the hub's topics.
  const usable = id.startsWith('-100') && forum;
  console.log(`  ${usable ? 'OK ' : 'NO '} ${id}  ${dialog.title}${usable ? '' : '  (turn Topics on in this group, then run this again: its id changes)'}`);
}
console.log('\nSession (a secret: paste it on Leads ▸ Facebook ▸ Settings ▸ Telegram, on one ERP only, and never share it):\n');
console.log(client.session.save());
await client.disconnect();
rl.close();
process.exit(0);
