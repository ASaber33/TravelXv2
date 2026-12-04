const fs = require('node:fs/promises');
const path = require('node:path');
const { Client } = require('pg');

async function main() {
    const connectionString = process.env.DATABASE_URL_UNPOOLED;
    if (!connectionString) {
        throw new Error('Set DATABASE_URL_UNPOOLED to the direct Postgres connection string before running migrations.');
    }

    const migration = await fs.readFile(
        path.join(__dirname, '..', 'migrations', '001_vercel_auth_state.sql'),
        'utf8'
    );
    const client = new Client({ connectionString });
    try {
        await client.connect();
        await client.query(migration);
        console.log('TravelX auth database migration completed.');
    } finally {
        await client.end();
    }
}

main().catch(error => {
    console.error('TravelX database migration failed:', error.message);
    process.exitCode = 1;
});
