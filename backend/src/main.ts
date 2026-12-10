import { buildApp } from './app.js';
import { config, liveConfigured } from './config.js';
import { workingDir } from './project/projects.js';

const { app, projects } = await buildApp();
await app.listen({ port: config.port, host: config.host });
const shop = await projects.active('shop');
console.log(`CodeGraph backend listening on http://${config.host}:${config.port}`);
console.log(`Sample project: shop @ ${shop.revision} (working copy: ${workingDir('shop')})`);
console.log(`AI: mode=${config.ai.mode} provider=gemini model=${config.ai.model} live=${liveConfigured() ? 'configured' : 'NOT configured (add a key in Settings, or set AI_API_KEY)'}`);
