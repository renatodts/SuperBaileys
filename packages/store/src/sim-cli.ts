import { SIM_READ_KEY, startSimStore } from './sim.js';

// `pnpm store:sim [port]`: a simulated store for development (docs/store-contract.md).

const port = Number(process.argv[2] ?? 3900);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  console.error('Usage: pnpm store:sim [port]');
  process.exit(1);
}
const sim = await startSimStore({ port });
console.log(`Simulated store: ${sim.baseUrl}`);
console.log(`Store read key:  ${SIM_READ_KEY}`);
console.log('The api needs STORE_MODE=test and STORE_SIM_HOSTS=127.0.0.1');
