const assert = require('node:assert/strict');
const test = require('node:test');

const originalVercel = process.env.VERCEL;
const configKeys = ['RESEND_API_KEY', 'EMAIL_FROM', 'APP_BASE_URL'];
const originalConfig = Object.fromEntries(configKeys.map(key => [key, process.env[key]]));
process.env.VERCEL = '1';
for (const key of configKeys) delete process.env[key];

const handleRequest = require('../server');

test('hosted reset requests report missing email settings as configuration errors', async () => {
    const response = {
        headersSent: false,
        status: null,
        body: null,
        writeHead(status) {
            this.status = status;
            this.headersSent = true;
        },
        end(body) {
            this.body = body;
        }
    };

    await handleRequest({
        method: 'POST',
        url: '/api/auth/forgot-password',
        body: { email: 'user@example.com' }
    }, response);

    assert.equal(response.status, 503);
    assert.match(JSON.parse(response.body).error, /RESEND_API_KEY/);
});

test.after(() => {
    if (originalVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = originalVercel;
    for (const [key, value] of Object.entries(originalConfig)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
});
