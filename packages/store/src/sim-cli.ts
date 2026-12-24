import {
  SIM_FEED_KEY,
  SIM_READ_KEY,
  SIM_RECEIVE_SECRET,
  SIM_SEND_SECRET,
  startSimStore,
} from './sim.js';

// `pnpm store:sim [port] [address for orders] [currency]`: a simulated store for development
// (docs/store-contract.md). The address is the one the store page shows, the currency the platform's.

const notify = process.argv[3];
const currency = process.argv[4];
const port = Number(process.argv[2] ?? 3900);
if (!Number.isInteger(port) || port < 1 || port > 65_535 || (notify && !URL.canParse(notify))) {
  console.error('Usage: pnpm store:sim [port] [address for orders] [currency]');
  process.exit(1);
}
const sim = await startSimStore({ port, notify });
if (currency) sim.state.info.currency = currency;
console.log(`Simulated store: ${sim.baseUrl}`);
console.log(`Store API key: ${SIM_READ_KEY}`);
console.log(`Outgoing webhook secret: ${SIM_SEND_SECRET}`);
console.log(`Incoming webhook secret: ${SIM_RECEIVE_SECRET}`);
console.log(`This platform's API key: ${SIM_FEED_KEY}`);
console.log(
  notify
    ? `Orders are told to ${notify}: open a purchase link to pay it, or ${new URL('/buy', sim.baseUrl)} to buy on the site. ${new URL('/message?to=5548999990000', sim.baseUrl)} asks for a WhatsApp message`
    : 'Give the address of the store page after the port to have orders told to it',
);
console.log(
  'Its orders are at /orders too: "Check now" of the store page brings the ones not told',
);
console.log('The api and the worker need STORE_MODE=test and STORE_SIM_HOSTS=127.0.0.1');

/** How often it reads what changed here; a real store may take 10 minutes. */
const READ_EVERY_MS = 30_000;
if (notify) {
  const changes = notify.replace(/\/events\/?$/, '/changes');
  const read = async () => {
    try {
      const n = await sim.readChanges(changes, SIM_FEED_KEY);
      if (n > 0) console.log(`Read ${n} changes; ${sim.contacts.size} contacts known`);
    } catch (err) {
      console.log(err instanceof Error ? err.message : 'reading of changes failed');
    }
    setTimeout(() => void read(), READ_EVERY_MS);
  };
  void read();
}
