const { spawnSync } = require('node:child_process');

const config = process.env.BRIZ_FIREBASE_CONFIG || '';
if (config && !/^[A-Za-z0-9_./-]+$/.test(config)) throw new Error('Invalid emulator configuration path.');
const result = spawnSync(
    `firebase emulators:exec ${config ? `--config "${config}" ` : ''}--project demo-briz-security --only "auth,firestore,functions,storage" "npx tsx scripts/customer-files-emulator.test.ts"`,
    [],
    {
    env: { ...process.env, FUNCTIONS_DISCOVERY_TIMEOUT: process.env.FUNCTIONS_DISCOVERY_TIMEOUT || '30000' },
    stdio: 'inherit',
    shell: true,
    },
);

if (result.error) throw result.error;
process.exit(result.status ?? 1);
