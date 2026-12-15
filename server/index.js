import { start } from './app.js';

const app = await start();
console.log(`Roundhouse listening on ${app.url}`);
