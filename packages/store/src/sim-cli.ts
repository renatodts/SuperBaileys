import { SIM_READ_KEY, SIM_SEND_SECRET, startSimStore } from './sim.js';

// `pnpm store:sim [port]`: a simulated store for development (docs/store-contract.md).

const port = Number(process.argv[2] ?? 3900);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  console.error('Usage: pnpm store:sim [port]');
  process.exit(1);
}
const sim = await startSimStore({ port });
console.log(`Simulated store: ${sim.baseUrl}`);
console.log(`Store read key:  ${SIM_READ_KEY}`);
console.log(`Secret of what we send: ${SIM_SEND_SECRET}`);
console.log('The api and the worker need STORE_MODE=test and STORE_SIM_HOSTS=127.0.0.1');
