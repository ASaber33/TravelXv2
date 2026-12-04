const assert = require('node:assert/strict');
const test = require('node:test');
const {
    EmailDeliveryError,
    sendNewsletterWelcomeEmail,
    sendPasswordResetEmail
} = require('../password-reset-email');

const configKeys = ['RESEND_API_KEY', 'EMAIL_FROM', 'APP_BASE_URL'];
const originalConfig = Object.fromEntries(configKeys.map(key => [key, process.env[key]]));
const originalFetch = global.fetch;

test('requires email provider and app URL configuration', async () => {
    for (const key of configKeys) delete process.env[key];

    await assert.rejects(
        sendPasswordResetEmail('user@example.com', 'reset-token'),
        error => error instanceof EmailDeliveryError && error.status === 503
    );
});

test('sends a reset email containing a URL for the configured app', async () => {
    process.env.RESEND_API_KEY = 'test-api-key';
    process.env.EMAIL_FROM = 'TravelX <reset@example.com>';
    process.env.APP_BASE_URL = 'https://travelx.example.com';
    let request;
    global.fetch = async (url, options) => {
        request = { url, options };
        return { ok: true, status: 200 };
    };

    try {
        await sendPasswordResetEmail('user@example.com', 'reset-token');
        assert.equal(request.url, 'https://api.resend.com/emails');
        assert.equal(request.options.headers.Authorization, 'Bearer test-api-key');
        const email = JSON.parse(request.options.body);
        assert.deepEqual(email.to, ['user@example.com']);
        assert.equal(email.from, 'TravelX <reset@example.com>');
        assert.match(email.text, /https:\/\/travelx\.example\.com\/Front-end\/pages\/reset-password\.html\?token=reset-token/);
        assert.match(email.html, /Reset your password/);
    } finally {
        global.fetch = originalFetch;
    }
});

test('reports provider rejection without returning a reset link', async () => {
    process.env.RESEND_API_KEY = 'test-api-key';
    process.env.EMAIL_FROM = 'TravelX <reset@example.com>';
    process.env.APP_BASE_URL = 'https://travelx.example.com';
    const originalConsoleError = console.error;
    console.error = () => {};
    global.fetch = async () => ({ ok: false, status: 403 });

    try {
        await assert.rejects(
            sendPasswordResetEmail('user@example.com', 'reset-token'),
            error => error instanceof EmailDeliveryError && error.status === 502
        );
    } finally {
        console.error = originalConsoleError;
        global.fetch = originalFetch;
    }
});

test('allows repeated TravelX welcome emails with a unique idempotency key per request', async () => {
    process.env.RESEND_API_KEY = 'test-api-key';
    process.env.EMAIL_FROM = 'TravelX <reset@example.com>';
    process.env.APP_BASE_URL = 'https://travelx.example.com';
    const requests = [];
    global.fetch = async (url, options) => {
        requests.push({ url, options });
        return { ok: true, status: 200 };
    };

    try {
        await sendNewsletterWelcomeEmail('reader@example.com', 'request-one');
        await sendNewsletterWelcomeEmail('reader@example.com', 'request-two');
        assert.equal(requests[0].url, 'https://api.resend.com/emails');
        assert.equal(requests[0].options.headers['Idempotency-Key'], 'newsletter-welcome/request-one');
        assert.equal(requests[1].options.headers['Idempotency-Key'], 'newsletter-welcome/request-two');
        const email = JSON.parse(requests[0].options.body);
        assert.deepEqual(email.to, ['reader@example.com']);
        assert.equal(email.subject, 'Welcome to TravelX');
        assert.match(email.text, /Thanks for subscribing/);
        assert.match(email.html, /Welcome to TravelX/);
    } finally {
        global.fetch = originalFetch;
    }
});

test.after(() => {
    for (const [key, value] of Object.entries(originalConfig)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    global.fetch = originalFetch;
});
