const fs = require('node:fs/promises');
const path = require('node:path');
const { Client } = require('pg');

async function main() {
    const connectionString = process.env.DATABASE_URL_UNPOOLED;
    if (!connectionString) {
        throw new Error('Set DATABASE_URL_UNPOOLED to the direct Postgres connection string before running migrations.');
    }

    const migrationsDirectory = path.join(__dirname, '..', 'migrations');
    const migrations = (await fs.readdir(migrationsDirectory))
        .filter(file => /^\d+_.+\.sql$/.test(file))
        .sort();
    const client = new Client({ connectionString });
    try {
        await client.connect();
        for (const migration of migrations) {
            await client.query(await fs.readFile(path.join(migrationsDirectory, migration), 'utf8'));
        }
        console.log(`TravelX database migrations completed (${migrations.length}).`);
    } finally {
        await client.end();
    }
}

main().catch(error => {
    console.error('TravelX database migration failed:', error.message);
    process.exitCode = 1;
});
