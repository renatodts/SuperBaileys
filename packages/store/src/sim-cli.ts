import { SIM_READ_KEY, SIM_RECEIVE_SECRET, SIM_SEND_SECRET, startSimStore } from './sim.js';

// `pnpm store:sim [port] [address for orders]`: a simulated store for development
// (docs/store-contract.md). The address is the one the store page shows.

const notify = process.argv[3];
const port = Number(process.argv[2] ?? 3900);
if (!Number.isInteger(port) || port < 1 || port > 65_535 || (notify && !URL.canParse(notify))) {
  console.error('Usage: pnpm store:sim [port] [address for orders]');
  process.exit(1);
}
const sim = await startSimStore({ port, notify });
console.log(`Simulated store: ${sim.baseUrl}`);
console.log(`Store read key:  ${SIM_READ_KEY}`);
console.log(`Secret of what we send: ${SIM_SEND_SECRET}`);
console.log(`Secret of what the store sends: ${SIM_RECEIVE_SECRET}`);
console.log(
  notify
    ? `Orders are told to ${notify}: open a purchase link to pay it, or ${new URL('/comprar', sim.baseUrl)} to buy on the site`
    : 'Give the address of the store page after the port to have orders told to it',
);
console.log('The api and the worker need STORE_MODE=test and STORE_SIM_HOSTS=127.0.0.1');
